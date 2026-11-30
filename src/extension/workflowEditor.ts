import * as vscode from "vscode";
import type { WorkflowDiff } from "../core/diff/types";
import { type DiffSide, diffWorkflow } from "../core/diff/workflowDiff";
import { buildWorkflow } from "../core/model/dcworkflow";
import type { ExtensionToWebview, OperationRequest, WebviewToExtension } from "../core/protocol";
import { type ProblemView, problemViews } from "../core/validate/rules";
import { buildView } from "../core/view/workflowView";
import { DEFINITION_VIEW_TYPE } from "../core/viewType";
import { XmlError } from "../core/xml/errors";
import { parseXml } from "../core/xml/tree";
import { runOperation, vscodePrompts } from "./applyOperation";
import { ChangeFeed } from "./changeFeed";
import { findWorkflowsXml } from "./definitionLocator";
import { problemsIn, translationsOf, VALIDATION_SETTING } from "./diagnostics";
import { type BaselineFactory, type BaselineSource, gitBaseline } from "./gitBaseline";
import { LAYOUT_SETTING, type LayoutStore } from "./layoutStore";
import { PermissionClipboardStore } from "./permissionClipboard";
import { revealInXml } from "./revealInXml";
import type { DocumentTranslations, TranslationStore } from "./translationStore";
import { type EditorHost, setupWebview } from "./webviewHtml";
import type { WorkflowsEditorProvider } from "./workflowsEditor";

const DEBOUNCE_MS = 150;

/**
 * Ce que la webview affiche d'un XML. `workflow` sert aux traductions, qui arrivent
 * et changent à leur rythme ; avec `document`, aux différences avec le dernier commit.
 */
interface Model extends DiffSide {
  problems: ProblemView[];
}

/** Éditeur de `workflows/<id>/definition.xml`. */
export class WorkflowEditorProvider implements vscode.CustomTextEditorProvider {
  private readonly acceptedLineEndings = new Set<string>();
  private readonly clipboard = new PermissionClipboardStore();

  constructor(
    private readonly host: EditorHost,
    private readonly layouts: LayoutStore,
    private readonly translations: TranslationStore,
    private readonly workflows: WorkflowsEditorProvider,
    private readonly baselines: BaselineFactory = gitBaseline,
  ) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const { host, layouts, acceptedLineEndings, clipboard, translations } = this;
    const session = new Session(
      host,
      layouts,
      acceptedLineEndings,
      clipboard,
      translations,
      document,
      panel.webview,
      this.baselines(document),
      this.workflows,
    );
    setupWebview(this.host, DEFINITION_VIEW_TYPE, document, panel, (message) => session.handle(message));
    const visibility = panel.onDidChangeViewState(() => session.shown(panel.visible));
    panel.onDidDispose(() => {
      visibility.dispose();
      session.dispose();
    });
  }
}

/** Tient une webview à jour avec son document. */
class Session {
  /** Dernier modèle d'un XML valide, renvoyé à une webview recréée. */
  private lastModel: Model | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** Les éditions passent une à une : chacune part du texte laissé par la précédente. */
  private operations: Promise<unknown> = Promise.resolve();
  private readonly subscriptions: vscode.Disposable[];
  private readonly translations: DocumentTranslations;
  private readonly changes = new ChangeFeed<DiffSide, WorkflowDiff>((text) => {
    const document = parseXml(text);
    const workflow = buildWorkflow(document);
    return { document, workflow, view: buildView(document, workflow) };
  }, diffWorkflow);

  constructor(
    private readonly host: EditorHost,
    private readonly layouts: LayoutStore,
    private readonly acceptedLineEndings: Set<string>,
    private readonly clipboard: PermissionClipboardStore,
    private readonly translationStore: TranslationStore,
    private readonly document: vscode.TextDocument,
    private readonly webview: vscode.Webview,
    private readonly baseline: BaselineSource,
    private readonly workflows: WorkflowsEditorProvider,
  ) {
    const { translations, release } = translationStore.acquire(document.uri);
    this.translations = translations;
    this.subscriptions = [
      new vscode.Disposable(release),
      baseline,
      baseline.onDidChange(() => void this.sendChanges()),
      translations.onDidChange(() => {
        void this.sendTranslations();
        void this.sendProblems();
      }),
      clipboard.onDidChange((value) => void this.post({ type: "clipboard", clipboard: value })),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === document && event.contentChanges.length > 0) {
          this.scheduleUpdate();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(LAYOUT_SETTING, document.uri)) {
          void this.sendLayout();
        }
        if (event.affectsConfiguration(VALIDATION_SETTING, document.uri)) {
          void this.sendProblems();
        }
      }),
    ];
  }

  async handle(message: WebviewToExtension): Promise<void> {
    switch (message.type) {
      case "ready":
        this.changes.reset();
        await this.sendLayout();
        await this.update({ resend: true });
        if (this.clipboard.current) {
          await this.post({ type: "clipboard", clipboard: this.clipboard.current });
        }
        break;
      case "copy":
        this.clipboard.copy(message.clipboard);
        break;
      case "setLanguage": {
        const offered = this.lastModel && translationsOf(this.lastModel.workflow, this.translations)?.languages;
        if (offered?.includes(message.language)) {
          await this.translationStore.setPreferredLanguage(message.language);
        }
        break;
      }
      case "moveNodes":
        await this.layouts.save(this.document.uri, message.positions);
        break;
      case "resetLayout":
        await this.resetLayout();
        break;
      case "openWorkflows":
        await this.openWorkflows();
        break;
      case "revealInXml":
        await revealInXml(this.document, message.ref);
        break;
      case "op": {
        const done = this.operations.then(() => this.operate(message.request));
        this.operations = done.catch(() => undefined);
        await done;
        break;
      }
      case "rendered":
        this.host.rendered.fire({ uri: this.document.uri, nodes: message.nodes, edges: message.edges });
        break;
    }
  }

  private async resetLayout(): Promise<void> {
    const file =
      this.layouts.mode(this.document.uri) === "file"
        ? " definition.layout.json sera supprimé, puis recréé au prochain déplacement."
        : "";
    const confirmed = await vscodePrompts.confirm(
      "Réorganiser le graphe ?",
      `Les états reprennent la disposition automatique et les flèches déviées sont redressées. Les positions actuelles seront perdues, sans annulation possible.${file} Le XML n'est pas modifié.`,
      "Réorganiser",
    );
    if (confirmed && (await this.layouts.reset(this.document.uri))) {
      await this.post({ type: "layout", positions: {}, reset: true });
    }
  }

  private async openWorkflows(): Promise<void> {
    const target = await findWorkflowsXml(this.document.uri, vscodePrompts);
    if (target) {
      // `workflows.xml` désigne un workflow par son dossier, pas par son `workflow_id`.
      await this.workflows.show(target, this.document.uri.path.split("/").at(-2)!);
    }
  }

  shown(visible: boolean): void {
    if (visible) {
      void this.baseline.refresh();
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  private async operate(request: OperationRequest): Promise<void> {
    const outcome = await runOperation(this.document, request, {
      prompts: vscodePrompts,
      acceptedLineEndings: this.acceptedLineEndings,
      beforeApply: ({ copies, positions }) => this.post({ type: "nodePositions", copies, positions }),
    });
    if (outcome) {
      await this.layouts.carryOver(this.document.uri, outcome.copies, outcome.positions);
    }
    // Même sans changement : après un refus, les champs reprennent la valeur du XML.
    clearTimeout(this.timer);
    await this.update();
    if (outcome?.select) {
      await this.post({ type: "select", ref: outcome.select });
    }
    if (outcome?.showVariable !== undefined) {
      await this.post({ type: "showVariable", key: outcome.showVariable });
    }
  }

  private scheduleUpdate(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), DEBOUNCE_MS);
  }

  /** `resend` : la webview vient d'être (re)créée et n'a plus de graphe. */
  private async update({ resend = false } = {}): Promise<void> {
    let model: Model;
    try {
      model = this.read();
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

  /** Après un changement de réglage ou de traductions. Le modèle n'est pas renvoyé : les champs en cours de saisie restent. */
  private async sendProblems(): Promise<void> {
    let model: Model;
    try {
      model = this.read();
    } catch (error) {
      if (!(error instanceof XmlError)) {
        throw error;
      }
      // Le réglage s'appliquera au prochain XML valide.
      return;
    }
    // La vue ne change pas : si le texte a changé, la mise à jour en attente suivra.
    if (this.lastModel) {
      this.lastModel = { ...this.lastModel, problems: model.problems };
      await this.post({ type: "diagnostics", problems: model.problems });
    }
  }

  /** Lève une `XmlError` si le texte est invalide. */
  private read(): Model {
    const document = parseXml(this.document.getText());
    const workflow = buildWorkflow(document);
    return {
      document,
      workflow,
      view: buildView(document, workflow),
      problems: problemViews(problemsIn(document, workflow, this.document.uri, this.translations)),
    };
  }

  private async sendModel({ view, problems }: Model): Promise<void> {
    await this.post({ type: "model", view });
    await this.post({ type: "diagnostics", problems });
    await this.sendTranslations();
    await this.sendChanges();
  }

  /** Du dernier modèle, sans relire le texte : les marques suivent la vue affichée. */
  private async sendChanges(): Promise<void> {
    const next = this.lastModel && this.changes.next(this.baseline.current, this.lastModel);
    if (next) {
      await this.post({ type: "changes", changes: next.changes });
    }
  }

  /** Celles du dernier modèle, sans relire les `.po`. Rien tant qu'ils ne sont pas chargés. */
  private async sendTranslations(): Promise<void> {
    const translations = this.lastModel && translationsOf(this.lastModel.workflow, this.translations);
    if (translations) {
      await this.post({ type: "translations", translations });
    }
  }

  private async sendLayout(): Promise<void> {
    await this.post({ type: "layout", positions: await this.layouts.load(this.document.uri) });
  }

  private async post(message: ExtensionToWebview): Promise<void> {
    await this.webview.postMessage(message);
  }
}
