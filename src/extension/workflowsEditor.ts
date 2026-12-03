import * as vscode from "vscode";
import type { WorkflowsDiff } from "../core/diff/types";
import { diffWorkflowsTool, type ToolSide } from "../core/diff/workflowsDiff";
import { buildWorkflowTool } from "../core/model/workflows";
import type { ExtensionToWebview, RevealTarget, WebviewToExtension, WorkflowsRequest } from "../core/protocol";
import { buildWorkflowsView, citedWorkflows, typeKeys } from "../core/view/workflowsView";
import { WORKFLOWS_VIEW_TYPE } from "../core/viewType";
import { XmlError } from "../core/xml/errors";
import { parseXml } from "../core/xml/tree";
import { vscodePrompts } from "./applyOperation";
import { runWorkflowsOperation } from "./applyWorkflowsOperation";
import { ChangeFeed } from "./changeFeed";
import {
  definitionStatus,
  type Definitions,
  findDefinitions,
  folderName,
  openWorkflow,
  searchWorkspace,
  type WorkspaceSearch,
} from "./definitionLocator";
import type { DeletionContext } from "./deleteWorkflow";
import { type BaselineFactory, type BaselineSource, gitBaseline } from "./gitBaseline";
import { revealElement } from "./revealInXml";
import { type EditorHost, setupWebview } from "./webviewHtml";

const DEBOUNCE_MS = 150;

/** Throws an `XmlError` if the text is invalid. */
function read(text: string): ToolSide {
  const document = parseXml(text);
  const tool = buildWorkflowTool(document);
  return { document, tool, view: buildWorkflowsView(document, tool) };
}

/** Editor of `workflows.xml` (content types ↔ workflows). */
export class WorkflowsEditorProvider implements vscode.CustomTextEditorProvider {
  private readonly acceptedLineEndings = new Set<string>();
  /** The open editors, by URI. */
  private readonly sessions = new Map<string, { session: Session; panel: vscode.WebviewPanel }>();
  /** The workflows to show in a file whose editor is not open yet. */
  private readonly requests = new Map<string, string>();

  constructor(
    private readonly host: EditorHost,
    private readonly forgetDefinition: DeletionContext["forgetDefinition"],
    private readonly search: WorkspaceSearch = searchWorkspace,
    private readonly baselines: BaselineFactory = gitBaseline,
  ) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const { host, forgetDefinition, search, acceptedLineEndings } = this;
    const baseline = this.baselines(document);
    const session = new Session(host, forgetDefinition, search, acceptedLineEndings, document, panel.webview, baseline);
    const key = document.uri.toString();
    const entry = { session, panel };
    this.sessions.set(key, entry);
    const request = this.requests.get(key);
    if (request !== undefined) {
      this.requests.delete(key);
      session.want(request);
    }
    setupWebview(host, WORKFLOWS_VIEW_TYPE, document, panel, (message) => session.handle(message));
    const visibility = panel.onDidChangeViewState(() => session.shown(panel.visible));
    panel.onDidDispose(() => {
      visibility.dispose();
      session.dispose();
      if (this.sessions.get(key) === entry) {
        this.sessions.delete(key);
      }
    });
  }

  /** Opens `workflows.xml` and brings on screen the block of the workflow whose folder is `folder`. */
  async show(uri: vscode.Uri, folder: string): Promise<void> {
    const key = uri.toString();
    const open = this.sessions.get(key);
    // Before opening: a recreated webview may send `ready` during it.
    if (open) {
      open.session.want(folder);
    } else {
      this.requests.set(key, folder);
    }
    // An already visible editor stays in its column.
    const column = open?.panel.visible ? open.panel.viewColumn : undefined;
    await vscode.commands.executeCommand("vscode.openWith", uri, WORKFLOWS_VIEW_TYPE, column);
    await open?.session.showWanted();
  }
}

/** Keeps a webview up to date with its document. */
class Session {
  /** Last valid XML: its view is sent back to a recreated webview. */
  private lastModel: ToolSide | undefined;
  private readonly changes = new ChangeFeed<ToolSide, WorkflowsDiff>(read, diffWorkflowsTool);
  private timer: NodeJS.Timeout | undefined;
  private definitionsTimer: NodeJS.Timeout | undefined;
  /** Searching for `definition.xml` files can be long: it is not redone at each keystroke. */
  private definitions: Promise<Definitions> | undefined;
  /** Edits go one at a time: each one starts from the text left by the previous one. */
  private operations: Promise<unknown> = Promise.resolve();
  /** The shape of modified `<type>` elements, so that a round trip leaves no diff. */
  private readonly shapes = new Map<string, string>();
  private readonly subscriptions: vscode.Disposable[];
  /** The webview has its view and has not been hidden since: a message reaches it. */
  private live = false;
  /** The folder of the workflow to show as soon as possible. */
  private wanted: string | undefined;

  constructor(
    private readonly host: EditorHost,
    private readonly forgetDefinition: DeletionContext["forgetDefinition"],
    private readonly search: WorkspaceSearch,
    private readonly acceptedLineEndings: Set<string>,
    private readonly document: vscode.TextDocument,
    private readonly webview: vscode.Webview,
    private readonly baseline: BaselineSource,
  ) {
    this.subscriptions = [
      baseline,
      baseline.onDidChange(() => void this.sendChanges()),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === document && event.contentChanges.length > 0) {
          clearTimeout(this.timer);
          this.timer = setTimeout(() => void this.update(), DEBOUNCE_MS);
        }
      }),
      // The profile is watched even outside the open folder.
      ...this.watch(new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, ".."), "workflows/*/definition.xml")),
      ...this.watch("**/workflows/*/definition.xml"),
    ];
  }

  async handle(message: WebviewToExtension): Promise<void> {
    switch (message.type) {
      case "ready":
        // A hidden then recreated webview: the watching may have missed a change.
        this.definitions = undefined;
        this.changes.reset();
        await this.update({ resend: true });
        this.live = true;
        await this.showWanted();
        break;
      case "workflowsOp": {
        const done = this.operations.then(() => this.operate(message.request));
        this.operations = done.catch(() => undefined);
        await done;
        break;
      }
      case "openWorkflow":
        await openWorkflow(await this.findDefinitions(), message.workflowId, vscodePrompts);
        break;
      case "revealChain":
        await this.reveal(message.target);
        break;
      case "revealInXml":
        // The “Invalid XML” banner: the line in error.
        await this.reveal();
        break;
      case "rendered":
        this.host.rendered.fire({ uri: this.document.uri, nodes: message.nodes, edges: message.edges });
        break;
    }
  }

  shown(visible: boolean): void {
    if (visible) {
      void this.baseline.refresh();
    } else {
      // The webview is destroyed: it will send `ready` again.
      this.live = false;
    }
  }

  want(folder: string): void {
    this.wanted = folder;
  }

  /** No effect while the webview cannot receive: `ready` will come back to it. */
  async showWanted(): Promise<void> {
    const folder = this.wanted;
    if (!this.live || folder === undefined) {
      return;
    }
    this.wanted = undefined;
    // Without any view, the XML has never been readable: the banner already says so.
    if (!this.lastModel) {
      return;
    }
    const cited = citedWorkflows(this.lastModel.view);
    const workflowId = cited.find((id) => id === folder) ?? cited.find((id) => folderName(id) === folder);
    if (workflowId === undefined) {
      vscodePrompts.info(`“${folder}” is not referenced anywhere in workflows.xml.`);
      return;
    }
    await this.post({ type: "showWorkflow", workflowId });
  }

  dispose(): void {
    clearTimeout(this.timer);
    clearTimeout(this.definitionsTimer);
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  private watch(pattern: vscode.GlobPattern): vscode.Disposable[] {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern, false, true, false);
    const refresh = () => {
      clearTimeout(this.definitionsTimer);
      this.definitionsTimer = setTimeout(() => {
        this.definitions = undefined;
        void this.sendDefinitions();
      }, DEBOUNCE_MS);
    };
    return [watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh)];
  }

  private reveal(target?: RevealTarget): Promise<void> {
    return revealElement(this.document, (parsed) => {
      const tool = buildWorkflowTool(parsed);
      if (!target) {
        return tool.source;
      }
      switch (target.kind) {
        case "default":
          return tool.defaultChain?.source;
        case "type":
          return tool.types[typeKeys(tool).indexOf(target.key)]?.source;
        case "declaration":
          return tool.declarations.find(({ name }) => name === target.name)?.source;
      }
    });
  }

  private async operate(request: WorkflowsRequest): Promise<void> {
    const { created } = await runWorkflowsOperation(this.document, request, {
      prompts: vscodePrompts,
      acceptedLineEndings: this.acceptedLineEndings,
      shapes: this.shapes,
      definitions: () => this.findDefinitions(),
      forgetDefinition: this.forgetDefinition,
    });
    if (created !== undefined || request.type === "deleteWorkflow") {
      // Without waiting for the watcher: a new file must be known, a deleted one forgotten.
      // Even after a failed deletion, which may have removed some files.
      this.definitions = undefined;
    }
    clearTimeout(this.timer);
    await this.update();
    if (created !== undefined) {
      await this.post({ type: "showWorkflow", workflowId: created });
    }
  }

  /** `resend`: the webview has just been (re)created and no longer has a view. */
  private async update({ resend = false } = {}): Promise<void> {
    let model: ToolSide;
    try {
      model = read(this.document.getText());
    } catch (error) {
      if (!(error instanceof XmlError)) {
        throw error;
      }
      if (resend && this.lastModel) {
        await this.sendModel(this.lastModel);
      }
      await this.post({ type: "parseError", line: error.line, message: error.message });
      return;
    }
    this.lastModel = model;
    await this.sendModel(model);
  }

  private async sendModel({ view }: ToolSide): Promise<void> {
    await this.post({ type: "workflowsModel", view });
    await this.sendChanges();
    // Without waiting: the view is displayed before the search ends.
    void this.sendDefinitions();
  }

  private async sendChanges(): Promise<void> {
    const next = this.lastModel && this.changes.next(this.baseline.current, this.lastModel);
    if (next) {
      await this.post({ type: "workflowsChanges", changes: next.changes });
    }
  }

  private findDefinitions(): Promise<Definitions> {
    if (!this.definitions) {
      const search = findDefinitions(this.document.uri, this.search);
      this.definitions = search;
      // A failed search must not stay in memory.
      search.catch(() => {
        if (this.definitions === search) {
          this.definitions = undefined;
        }
      });
    }
    return this.definitions;
  }

  private async sendDefinitions(): Promise<void> {
    const search = this.findDefinitions();
    let definitions: Definitions;
    try {
      definitions = await search;
    } catch (error) {
      console.error(error);
      return;
    }
    // A more recent search is in progress: it will send its own result.
    if (this.definitions !== search || !this.lastModel) {
      return;
    }
    const statuses = Object.fromEntries(
      citedWorkflows(this.lastModel.view).map((id) => [id, definitionStatus(definitions, id)]),
    );
    await this.post({ type: "definitions", statuses });
  }

  private async post(message: ExtensionToWebview): Promise<void> {
    await this.webview.postMessage(message);
  }
}
