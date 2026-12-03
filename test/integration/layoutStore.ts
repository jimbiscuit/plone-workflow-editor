import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { LAYOUT_SETTING, LayoutStore } from "../../src/extension/layoutStore";

/** The three modes of `ploneWorkflow.layout.mode`, with the real VS Code file system. */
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
    console.log("ok - layout workspaceState (default): stores without creating a file");

    assert.equal(await store.reset(uri), true);
    assert.deepEqual(await store.load(uri), {});
    // A rearrangement requested during a write goes after it.
    const [, forgotten] = await Promise.all([store.save(uri, a), store.reset(uri)]);
    assert.equal(forgotten, true);
    assert.deepEqual(await store.load(uri), {});
    console.log("ok - layout workspaceState: rearranging forgets the positions");

    await store.save(uri, a);
    await setMode("auto");
    // Whatever the mode: the definition has been deleted.
    await store.forget(uri);
    await setMode(undefined);
    assert.deepEqual(await store.load(uri), {});
    console.log("ok - layout: a deleted definition leaves nothing in the workspace state");

    await setMode("auto");
    await store.save(uri, { a: { x: 9, y: 9 } });
    assert.deepEqual(await store.load(uri), {});
    assert.equal(await store.reset(uri), true);
    await noFile();
    console.log("ok - layout auto: nothing is read or written");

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
    assert.equal((await stat(file)).mtimeMs, mtimeMs, "file rewritten without changes");
    assert.deepEqual(warnings, []);
    console.log("ok - layout file: creates the file, keeps absent entries, no useless rewrite");

    assert.equal(await store.reset(uri), true);
    await noFile();
    assert.equal(await store.reset(uri), true, "without a file, there is nothing to erase");
    assert.deepEqual(warnings, []);
    await store.save(uri, { ...a, ...b });
    assert.equal(await readFile(file, "utf8"), written);
    console.log("ok - layout file: rearranging deletes the file, recreated at the next move");

    const conflict = `<<<<<<< HEAD\n${written}>>>>>>> autre\n`;
    await writeFile(file, conflict);
    assert.deepEqual(await store.load(uri), {});
    await store.save(uri, a);
    assert.equal(await readFile(file, "utf8"), conflict);
    assert.equal(warnings.length, 2);
    assert.equal(await store.reset(uri), false);
    assert.equal(await readFile(file, "utf8"), conflict);
    assert.equal(warnings.length, 3);
    console.log("ok - layout file: an unreadable file is reported, never overwritten or deleted");

    // `definition.xml` is a file here: nothing can be created “inside” it.
    await writeFile(uri.fsPath, "");
    warnings.length = 0;
    await store.save(vscode.Uri.joinPath(uri, "definition.xml"), a);
    assert.equal(warnings.length, 1, "access failure not reported");
    console.log("ok - layout file: a file access failure is reported");
  } finally {
    await setMode(undefined);
  }
}
