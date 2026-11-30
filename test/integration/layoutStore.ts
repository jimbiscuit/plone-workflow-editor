import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { LAYOUT_SETTING, LayoutStore } from "../../src/extension/layoutStore";

/** Les trois modes de `ploneWorkflow.layout.mode`, avec le vrai système de fichiers de VS Code. */
export async function checkLayoutStore(directory: string): Promise<void> {
  const folder = join(directory, "layout");
  await mkdir(folder);
  const uri = vscode.Uri.file(join(folder, "definition.xml"));
  const file = join(folder, "definition.layout.json");

  const memory = new Map<string, unknown>();
  const state: vscode.Memento = {
    keys: () => [...memory.keys()],
    get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
    update: async (key, value) => void memory.set(key, value),
  };
  const warnings: string[] = [];
  const store = new LayoutStore(state, (message) => warnings.push(message));
  const setMode = (mode: string | undefined) =>
    vscode.workspace
      .getConfiguration()
      .update(LAYOUT_SETTING, mode, vscode.ConfigurationTarget.Global);
  const noFile = () => assert.rejects(stat(file), { code: "ENOENT" });
  const a = { a: { x: 1, y: 2 } };
  const b = { b: { x: 3.4, y: 4 } };

  try {
    assert.equal(vscode.workspace.getConfiguration().inspect(LAYOUT_SETTING)?.defaultValue, "workspaceState");
    assert.equal(store.mode(uri), "workspaceState");
    await Promise.all([store.save(uri, a), store.save(uri, b)]);
    assert.deepEqual(await store.load(uri), { ...a, ...b });
    await noFile();
    console.log("ok - layout workspaceState (défaut) : mémorise sans créer de fichier");

    await setMode("auto");
    await store.save(uri, { a: { x: 9, y: 9 } });
    assert.deepEqual(await store.load(uri), {});
    await noFile();
    console.log("ok - layout auto : rien n'est lu ni écrit");

    await setMode("file");
    assert.deepEqual(await store.load(uri), {});
    await noFile();
    await Promise.all([store.save(uri, b), store.save(uri, a)]);
    const written =
      '{\n  "version": 1,\n  "nodes": {\n    "a": { "x": 1, "y": 2 },\n    "b": { "x": 3, "y": 4 }\n  }\n}\n';
    assert.equal(await readFile(file, "utf8"), written);
    const { mtimeMs } = await stat(file);
    await new Promise((done) => setTimeout(done, 50));
    await store.save(uri, a);
    assert.equal((await stat(file)).mtimeMs, mtimeMs, "fichier réécrit sans changement");
    assert.deepEqual(warnings, []);
    console.log("ok - layout file : crée le fichier, garde les entrées absentes, pas de réécriture inutile");

    const conflict = `<<<<<<< HEAD\n${written}>>>>>>> autre\n`;
    await writeFile(file, conflict);
    assert.deepEqual(await store.load(uri), {});
    await store.save(uri, a);
    assert.equal(await readFile(file, "utf8"), conflict);
    assert.equal(warnings.length, 2);
    console.log("ok - layout file : un fichier illisible est signalé et jamais écrasé");

    // `definition.xml` est ici un fichier : rien ne peut être créé « dedans ».
    await writeFile(uri.fsPath, "");
    warnings.length = 0;
    await store.save(vscode.Uri.joinPath(uri, "definition.xml"), a);
    assert.equal(warnings.length, 1, "échec d'accès non signalé");
    console.log("ok - layout file : un échec d'accès au fichier est signalé");
  } finally {
    await setMode(undefined);
  }
}
