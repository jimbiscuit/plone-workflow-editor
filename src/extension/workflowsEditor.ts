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
import { type BaselineFactory, type BaselineSource, gitBaseline } from "./gitBaseline";
import { revealElement } from "./revealInXml";
import { type EditorHost, setupWebview } from "./webviewHtml";

const DEBOUNCE_MS = 150;

/** Lève une `XmlError` si le texte est invalide. */
function read(text: string): ToolSide {
  const document = parseXml(text);
  const tool = buildWorkflowTool(document);
  return { document, tool, view: buildWorkflowsView(document, tool) };
}

/** Éditeur de `workflows.xml` (types de contenu ↔ workflows). */
export class WorkflowsEditorProvider implements vscode.CustomTextEditorProvider {
  private readonly acceptedLineEndings = new Set<string>();
  /** Les éditeurs ouverts, par URI. */
  private readonly sessions = new Map<string, { session: Session; panel: vscode.WebviewPanel }>();
  /** Les workflows à montrer dans un fichier dont l'éditeur n'est pas encore ouvert. */
  private readonly requests = new Map<string, string>();

  constructor(
    private readonly host: EditorHost,
    private readonly search: WorkspaceSearch = searchWorkspace,
    private readonly baselines: BaselineFactory = gitBaseline,
  ) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const { host, search, acceptedLineEndings } = this;
    const baseline = this.baselines(document);
    const session = new Session(host, search, acceptedLineEndings, document, panel.webview, baseline);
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

  /** Ouvre `workflows.xml` et amène à l'écran le bloc du workflow dont `folder` est le dossier. */
  async show(uri: vscode.Uri, folder: string): Promise<void> {
    const key = uri.toString();
    const open = this.sessions.get(key);
    // Avant l'ouverture : une webview recréée peut envoyer `ready` pendant celle-ci.
    if (open) {
      open.session.want(folder);
    } else {
      this.requests.set(key, folder);
    }
    // Un éditeur déjà visible reste dans sa colonne.
    const column = open?.panel.visible ? open.panel.viewColumn : undefined;
    await vscode.commands.executeCommand("vscode.openWith", uri, WORKFLOWS_VIEW_TYPE, column);
    await open?.session.showWanted();
  }
}

/** Tient une webview à jour avec son document. */
class Session {
  /** Dernier XML valide : sa vue est renvoyée à une webview recréée. */
  private lastModel: ToolSide | undefined;
  private readonly changes = new ChangeFeed<ToolSide, WorkflowsDiff>(read, diffWorkflowsTool);
  private timer: NodeJS.Timeout | undefined;
  private definitionsTimer: NodeJS.Timeout | undefined;
  /** La recherche des `definition.xml` peut être longue : elle n'est pas refaite à chaque frappe. */
  private definitions: Promise<Definitions> | undefined;
  /** Les éditions passent une à une : chacune part du texte laissé par la précédente. */
  private operations: Promise<unknown> = Promise.resolve();
  /** La forme des `<type>` modifiés, pour qu'un aller-retour ne laisse aucun diff. */
  private readonly shapes = new Map<string, string>();
  private readonly subscriptions: vscode.Disposable[];
  /** La webview a sa vue et n'a pas été masquée depuis : un message l'atteint. */
  private live = false;
  /** Le dossier du workflow à montrer dès que possible. */
  private wanted: string | undefined;

  constructor(
    private readonly host: EditorHost,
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
      // Le profil est surveillé même hors du dossier ouvert.
      ...this.watch(new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, ".."), "workflows/*/definition.xml")),
      ...this.watch("**/workflows/*/definition.xml"),
    ];
  }

  async handle(message: WebviewToExtension): Promise<void> {
    switch (message.type) {
      case "ready":
        // Une webview masquée puis recréée : la surveillance a pu manquer un changement.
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
        // Le bandeau « XML invalide » : la ligne en erreur.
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
      // La webview est détruite : elle renverra `ready`.
      this.live = false;
    }
  }

  want(folder: string): void {
    this.wanted = folder;
  }

  /** Sans effet tant que la webview ne peut pas recevoir : `ready` y reviendra. */
  async showWanted(): Promise<void> {
    const folder = this.wanted;
    if (!this.live || folder === undefined) {
      return;
    }
    this.wanted = undefined;
    // Sans aucune vue, le XML n'a jamais été lisible : le bandeau le dit déjà.
    if (!this.lastModel) {
      return;
    }
    const cited = citedWorkflows(this.lastModel.view);
    const workflowId = cited.find((id) => id === folder) ?? cited.find((id) => folderName(id) === folder);
    if (workflowId === undefined) {
      vscodePrompts.info(`« ${folder} » n'est cité nulle part dans workflows.xml.`);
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
    });
    if (created !== undefined) {
      // Sans attendre la surveillance : le nouveau fichier doit être connu.
      this.definitions = undefined;
    }
    clearTimeout(this.timer);
    await this.update();
    if (created !== undefined) {
      await this.post({ type: "showWorkflow", workflowId: created });
    }
  }

  /** `resend` : la webview vient d'être (re)créée et n'a plus de vue. */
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
    // Sans attendre : la vue s'affiche avant la fin de la recherche.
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
      // Une recherche en échec ne doit pas rester en mémoire.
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
    // Une recherche plus récente est en cours : elle enverra son propre résultat.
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
