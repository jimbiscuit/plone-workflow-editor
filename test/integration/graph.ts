import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { DEFINITION_VIEW_TYPE } from "../../src/core/viewType";
import type { ExtensionApi } from "../../src/extension/extension";
import { revealInXml } from "../../src/extension/revealInXml";
import type { RenderedEvent } from "../../src/extension/webviewHtml";

/** Compiled into dist/test/. */
const FIXTURE = resolve(__dirname, "..", "..", "test/fixtures/real/article127_workflow/definition.xml");
const TIMEOUT_MS = 30_000;

/** The graph of a real workflow is displayed and follows XML changes. */
export async function checkGraph(api: ExtensionApi, directory: string): Promise<void> {
  const original = await readFile(FIXTURE);
  const file = join(directory, "profiles/default/workflows/article127_workflow/definition.xml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, original);
  const uri = vscode.Uri.file(file);

  // 13 states and 2 ghost nodes. This proves ELK runs under the webview CSP.
  await expectRender(api, uri, 15, 34, () =>
    vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE),
  );
  const document = await vscode.workspace.openTextDocument(uri);
  assert.equal(document.isDirty, false, "document marked as modified");
  assert.deepEqual(await readFile(file), original);
  console.log("ok - the article127 graph is displayed (15 nodes, 34 arrows) without modifying the file");

  const exit = '<exit-transition transition_id="resume"/>';
  const at = () => document.positionAt(document.getText().indexOf(exit));
  const removed = new vscode.Range(at(), at().translate(0, exit.length));
  await expectRender(api, uri, 15, 33, () => replace(uri, removed, ""));
  console.log("ok - the graph follows an XML modification");

  const end = () => document.positionAt(document.getText().lastIndexOf("</dc-workflow>"));
  const renders: RenderedEvent[] = [];
  const subscription = api.onDidRender((event) => renders.push(event));
  await replace(uri, new vscode.Range(end(), end()), '<state state_id="incomplet">\n');
  await new Promise((done) => setTimeout(done, 1500));
  subscription.dispose();
  assert.deepEqual(renders, [], "invalid XML must not replace the graph");

  await expectRender(api, uri, 16, 33, () => {
    const position = end();
    return replace(uri, new vscode.Range(position, position), "</state>\n");
  });
  console.log("ok - after invalid XML, the graph resynchronizes");

  // Hidden then shown again, the webview is recreated: it must get the last valid graph back.
  await replace(uri, new vscode.Range(end(), end()), "<cassé>");
  await new Promise((done) => setTimeout(done, 600));
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(FIXTURE), { preview: false });
  await expectRender(api, uri, 16, 33, () =>
    vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE),
  );
  console.log("ok - a webview recreated on invalid XML keeps the last valid graph");

  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  assert.deepEqual(await readFile(file), original);

  const reverted = await vscode.workspace.openTextDocument(uri);
  await revealInXml(reverted, { kind: "state", key: "accepted" });
  const editor = vscode.window.activeTextEditor;
  assert.ok(editor && editor.document === reverted, "text editor expected");
  const selected = reverted.getText(editor.selection);
  assert.match(selected, /^<state state_id="accepted"[\s\S]*<\/state>$/);
  assert.equal(selected.match(/<state /g)!.length, 1);
  console.log("ok - “Show in the XML” selects the element");

  const broken = reverted.positionAt(reverted.getText().indexOf('<state state_id="accepted"'));
  await replace(uri, new vscode.Range(broken, broken), "<cassé>");
  await revealInXml(reverted, { kind: "workflow" });
  const { selection } = vscode.window.activeTextEditor!;
  assert.ok(!selection.isEmpty, "the line in error must be selected");
  assert.equal(selection.start.character, 0);
  assert.equal(selection.start.line, selection.end.line);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("ok - on invalid XML, the line in error is selected");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

async function replace(uri: vscode.Uri, range: vscode.Range, text: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, range, text);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

/** Waits for the webview to announce a graph of this size. */
async function expectRender(
  api: ExtensionApi,
  uri: vscode.Uri,
  nodes: number,
  edges: number,
  action: () => Thenable<unknown>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let subscription: vscode.Disposable | undefined;
  const seen: string[] = [];
  const rendered = new Promise<void>((done, fail) => {
    timer = setTimeout(
      () => fail(new Error(`graph ${nodes}/${edges} expected, received: ${seen.join(", ") || "nothing"}`)),
      TIMEOUT_MS,
    );
    subscription = api.onDidRender((event) => {
      if (event.uri.toString() === uri.toString()) {
        seen.push(`${event.nodes}/${event.edges}`);
        if (event.nodes === nodes && event.edges === edges) {
          done();
        }
      }
    });
  });

  try {
    await Promise.all([rendered, action()]);
  } finally {
    clearTimeout(timer);
    subscription?.dispose();
  }
}
