import * as vscode from "vscode";
import { DEFINITION_VIEW_TYPE, viewTypeForPath, WORKFLOWS_VIEW_TYPE } from "../core/viewType";
import { registerDiagnostics } from "./diagnostics";
import { LayoutStore } from "./layoutStore";
import { TranslationStore } from "./translationStore";
import type { EditorHost, RenderedEvent, WebviewReadyEvent } from "./webviewHtml";
import { WorkflowEditorProvider } from "./workflowEditor";
import { WorkflowsEditorProvider } from "./workflowsEditor";

export interface ExtensionApi {
  /** Émis quand la webview d'un éditeur est chargée (utilisé par les tests d'intégration). */
  onDidWebviewReady: vscode.Event<WebviewReadyEvent>;
  /** Émis quand un nouveau graphe est affiché (utilisé par les tests d'intégration). */
  onDidRender: vscode.Event<RenderedEvent>;
}

export function activate(context: vscode.ExtensionContext): ExtensionApi {
  const webviewReady = new vscode.EventEmitter<WebviewReadyEvent>();
  const rendered = new vscode.EventEmitter<RenderedEvent>();
  const host: EditorHost = { extensionUri: context.extensionUri, webviewReady, rendered };
  const layouts = new LayoutStore(context.workspaceState);
  const translations = new TranslationStore(context.workspaceState);
  const workflowsEditor = new WorkflowsEditorProvider(host);

  context.subscriptions.push(
    webviewReady,
    rendered,
    vscode.window.registerCustomEditorProvider(
      DEFINITION_VIEW_TYPE,
      new WorkflowEditorProvider(host, layouts, translations, workflowsEditor),
    ),
    vscode.window.registerCustomEditorProvider(WORKFLOWS_VIEW_TYPE, workflowsEditor),
    vscode.commands.registerCommand("ploneWorkflow.openInEditor", openInEditor),
    registerDiagnostics(translations),
    translations,
  );

  return { onDidWebviewReady: webviewReady.event, onDidRender: rendered.event };
}

async function openInEditor(uri?: vscode.Uri): Promise<void> {
  const target = uri ?? vscode.window.activeTextEditor?.document.uri;
  const viewType = target && viewTypeForPath(target.path);
  if (!viewType) {
    await vscode.window.showWarningMessage(
      "Ouvrez un fichier workflows/<id>/definition.xml ou workflows.xml.",
    );
    return;
  }
  await vscode.commands.executeCommand("vscode.openWith", target, viewType);
}
