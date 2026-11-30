import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { DEFINITION_VIEW_TYPE, type ViewType, WORKFLOWS_VIEW_TYPE } from "../../src/core/viewType";
import { checkChanges } from "./changes";
import { checkDiagnostics } from "./diagnostics";
import { checkEncoding } from "./encoding";
import { checkLayoutStore } from "./layoutStore";
import { checkGraph } from "./graph";
import { checkOperations } from "./operations";
import { checkTranslations } from "./translations";
import { checkWorkflows } from "./workflows";
import type { ExtensionApi } from "../../src/extension/extension";

const EXTENSION_ID = "plone-tools.plone-workflow-editor";
const TIMEOUT_MS = 30_000;

const cases: { path: string; viewType: ViewType; content: string }[] = [
  {
    path: "profiles/default/workflows/demo_workflow/definition.xml",
    viewType: DEFINITION_VIEW_TYPE,
    content: '<?xml version="1.0"?>\n<dc-workflow workflow_id="demo_workflow">\n </dc-workflow>\n',
  },
  {
    path: "profiles/default/workflows.xml",
    viewType: WORKFLOWS_VIEW_TYPE,
    content: '<?xml version="1.0"?>\r\n<object name="portal_workflow">\r\n </object>\r\n',
  },
];

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<ExtensionApi>(EXTENSION_ID);
  assert.ok(extension, `extension ${EXTENSION_ID} introuvable`);
  const directory = await mkdtemp(join(tmpdir(), "pwe-files-"));
  // Ouvrir un XML en texte doit suffire à activer l'extension, donc la validation.
  await checkActivation(extension, directory);
  const api = await extension.activate();

  try {
    for (const { path, viewType, content } of cases) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
      const uri = vscode.Uri.file(file);

      // priority "option" : l'ouverture ordinaire reste l'éditeur de texte.
      await vscode.commands.executeCommand("vscode.open", uri);
      assert.ok(activeInput() instanceof vscode.TabInputText, `${path} : éditeur de texte attendu`);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await expectCustomEditor(api, uri, viewType, () =>
        vscode.commands.executeCommand("vscode.openWith", uri, viewType),
      );
      console.log(`ok - ${viewType} s'ouvre avec vscode.openWith`);

      await vscode.commands.executeCommand("vscode.open", uri, { preview: false });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await expectCustomEditor(api, uri, viewType, () =>
        vscode.commands.executeCommand("ploneWorkflow.openInEditor", uri),
      );
      console.log(`ok - ${viewType} s'ouvre avec la commande`);

      const document = await vscode.workspace.openTextDocument(uri);
      assert.equal(document.isDirty, false, `${path} : document marqué comme modifié`);
      assert.equal(document.getText(), content);
      assert.equal(await readFile(file, "utf8"), content);
      console.log(`ok - ${viewType} ne modifie pas le fichier`);

      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }

    await checkGraph(api, directory);
    await checkLayoutStore(directory);
    await checkEncoding(directory);
    await checkOperations(api, directory);
    await checkDiagnostics(directory);
    await checkTranslations(directory);
    await checkWorkflows(api, directory);
    await checkChanges(api, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkActivation(extension: vscode.Extension<ExtensionApi>, directory: string): Promise<void> {
  assert.ok(!extension.isActive, "l'extension est déjà active : le test ne prouverait rien");
  const file = join(directory, "activation.xml");
  await writeFile(file, "<racine/>\n");
  await vscode.window.showTextDocument(vscode.Uri.file(file));
  const deadline = Date.now() + TIMEOUT_MS;
  while (!extension.isActive) {
    assert.ok(Date.now() < deadline, "l'ouverture d'un XML n'a pas activé l'extension");
    await new Promise((done) => setTimeout(done, 50));
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  console.log("ok - ouvrir un XML en texte active l'extension");
}

function activeInput(): unknown {
  return vscode.window.tabGroups.activeTabGroup.activeTab?.input;
}

/** Ouvre un éditeur, attend le `ready` de sa webview et vérifie l'onglet actif. */
async function expectCustomEditor(
  api: ExtensionApi,
  uri: vscode.Uri,
  viewType: ViewType,
  open: () => Thenable<unknown>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let subscription: vscode.Disposable | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`pas de "ready" reçu de ${viewType}`)), TIMEOUT_MS);
    subscription = api.onDidWebviewReady((event) => {
      if (event.viewType === viewType && event.uri.toString() === uri.toString()) {
        resolve();
      }
    });
  });

  try {
    await Promise.all([ready, open()]);
  } finally {
    clearTimeout(timer);
    subscription?.dispose();
  }

  const input = activeInput();
  assert.ok(input instanceof vscode.TabInputCustom, `${viewType} : onglet personnalisé attendu`);
  assert.equal(input.viewType, viewType);
}
