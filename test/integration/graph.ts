import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { DEFINITION_VIEW_TYPE } from "../../src/core/viewType";
import type { ExtensionApi } from "../../src/extension/extension";
import { revealInXml } from "../../src/extension/revealInXml";
import type { RenderedEvent } from "../../src/extension/webviewHtml";

/** Compilé dans dist/test/. */
const FIXTURE = resolve(__dirname, "..", "..", "test/fixtures/real/article127_workflow/definition.xml");
const TIMEOUT_MS = 30_000;

/** Le graphe d'un vrai workflow s'affiche et suit les changements du XML. */
export async function checkGraph(api: ExtensionApi, directory: string): Promise<void> {
  const original = await readFile(FIXTURE);
  const file = join(directory, "profiles/default/workflows/article127_workflow/definition.xml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, original);
  const uri = vscode.Uri.file(file);

  // 13 états et 2 nœuds fantômes. Cela prouve qu'ELK tourne sous la CSP de la webview.
  await expectRender(api, uri, 15, 34, () =>
    vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE),
  );
  const document = await vscode.workspace.openTextDocument(uri);
  assert.equal(document.isDirty, false, "document marqué comme modifié");
  assert.deepEqual(await readFile(file), original);
  console.log("ok - le graphe d'article127 s'affiche (15 nœuds, 34 flèches) sans modifier le fichier");

  const exit = '<exit-transition transition_id="resume"/>';
  const at = () => document.positionAt(document.getText().indexOf(exit));
  const removed = new vscode.Range(at(), at().translate(0, exit.length));
  await expectRender(api, uri, 15, 33, () => replace(uri, removed, ""));
  console.log("ok - le graphe suit une modification du XML");

  const end = () => document.positionAt(document.getText().lastIndexOf("</dc-workflow>"));
  const renders: RenderedEvent[] = [];
  const subscription = api.onDidRender((event) => renders.push(event));
  await replace(uri, new vscode.Range(end(), end()), '<state state_id="incomplet">\n');
  await new Promise((done) => setTimeout(done, 1500));
  subscription.dispose();
  assert.deepEqual(renders, [], "un XML invalide ne doit pas remplacer le graphe");

  await expectRender(api, uri, 16, 33, () => {
    const position = end();
    return replace(uri, new vscode.Range(position, position), "</state>\n");
  });
  console.log("ok - après un XML invalide, le graphe se resynchronise");

  // Masquée puis réaffichée, la webview est recréée : elle doit retrouver le dernier graphe valide.
  await replace(uri, new vscode.Range(end(), end()), "<cassé>");
  await new Promise((done) => setTimeout(done, 600));
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(FIXTURE), { preview: false });
  await expectRender(api, uri, 16, 33, () =>
    vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE),
  );
  console.log("ok - une webview recréée sur un XML invalide garde le dernier graphe valide");

  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  assert.deepEqual(await readFile(file), original);

  const reverted = await vscode.workspace.openTextDocument(uri);
  await revealInXml(reverted, { kind: "state", key: "accepted" });
  const editor = vscode.window.activeTextEditor;
  assert.ok(editor && editor.document === reverted, "éditeur de texte attendu");
  const selected = reverted.getText(editor.selection);
  assert.match(selected, /^<state state_id="accepted"[\s\S]*<\/state>$/);
  assert.equal(selected.match(/<state /g)!.length, 1);
  console.log("ok - « Voir dans le XML » sélectionne l'élément");

  const broken = reverted.positionAt(reverted.getText().indexOf('<state state_id="accepted"'));
  await replace(uri, new vscode.Range(broken, broken), "<cassé>");
  await revealInXml(reverted, { kind: "workflow" });
  const { selection } = vscode.window.activeTextEditor!;
  assert.ok(!selection.isEmpty, "la ligne en erreur doit être sélectionnée");
  assert.equal(selection.start.character, 0);
  assert.equal(selection.start.line, selection.end.line);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("ok - sur un XML invalide, la ligne en erreur est sélectionnée");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

async function replace(uri: vscode.Uri, range: vscode.Range, text: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, range, text);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

/** Attend que la webview annonce un graphe de cette taille. */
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
      () => fail(new Error(`graphe ${nodes}/${edges} attendu, reçu : ${seen.join(", ") || "rien"}`)),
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
