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
  // Opening an XML as text must be enough to activate the extension, hence validation.
  await checkActivation(extension, directory);
  const api = await extension.activate();

  try {
    for (const { path, viewType, content } of cases) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
      const uri = vscode.Uri.file(file);

      // "option" priority: ordinary opening remains the text editor.
      await vscode.commands.executeCommand("vscode.open", uri);
      assert.ok(activeInput() instanceof vscode.TabInputText, `${path}: text editor expected`);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await expectCustomEditor(api, uri, viewType, () =>
        vscode.commands.executeCommand("vscode.openWith", uri, viewType),
      );
      console.log(`ok - ${viewType} opens with vscode.openWith`);

      await vscode.commands.executeCommand("vscode.open", uri, { preview: false });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await expectCustomEditor(api, uri, viewType, () =>
        vscode.commands.executeCommand("ploneWorkflow.openInEditor", uri),
      );
      console.log(`ok - ${viewType} opens with the command`);

      const document = await vscode.workspace.openTextDocument(uri);
      assert.equal(document.isDirty, false, `${path}: document marked as modified`);
      assert.equal(document.getText(), content);
      assert.equal(await readFile(file, "utf8"), content);
      console.log(`ok - ${viewType} does not modify the file`);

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
  assert.ok(!extension.isActive, "the extension is already active: the test would prove nothing");
  const file = join(directory, "activation.xml");
  await writeFile(file, "<racine/>\n");
  await vscode.window.showTextDocument(vscode.Uri.file(file));
  const deadline = Date.now() + TIMEOUT_MS;
  while (!extension.isActive) {
    assert.ok(Date.now() < deadline, "opening an XML did not activate the extension");
    await new Promise((done) => setTimeout(done, 50));
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  console.log("ok - opening an XML as text activates the extension");
}

function activeInput(): unknown {
  return vscode.window.tabGroups.activeTabGroup.activeTab?.input;
}

/** Opens an editor, waits for the `ready` of its webview and checks the active tab. */
async function expectCustomEditor(
  api: ExtensionApi,
  uri: vscode.Uri,
  viewType: ViewType,
  open: () => Thenable<unknown>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let subscription: vscode.Disposable | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no "ready" received from ${viewType}`)), TIMEOUT_MS);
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
  assert.ok(input instanceof vscode.TabInputCustom, `${viewType}: custom tab expected`);
  assert.equal(input.viewType, viewType);
}
