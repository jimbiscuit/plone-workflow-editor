import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { DIAGNOSTIC_SOURCE } from "../../src/extension/diagnostics";
import { type DocumentTranslations, TranslationStore } from "../../src/extension/translationStore";

const TIMEOUT_MS = 30_000;
/** Watching a folder starts with a delay. */
const WATCHER_START_MS = 2000;

const XML = [
  '<?xml version="1.0"?>',
  '<dc-workflow workflow_id="demo" initial_state="deposit">',
  ' <state state_id="deposit" title="deposit">',
  '  <exit-transition transition_id="authorize_FT"/>',
  " </state>",
  ' <transition transition_id="authorize_FT" title="authorize" new_state="deposit"/>',
  "</dc-workflow>",
  "",
].join("\n");

const entities = {
  states: [{ key: "deposit", id: "deposit", title: "deposit" }],
  transitions: [{ key: "authorize_FT", id: "authorize_FT", title: "authorize" }],
};

const po = (entries: Record<string, string>) =>
  Object.entries(entries)
    .map(([id, text]) => `msgid "${id}"\nmsgstr "${text}"\n`)
    .join("\n");

async function write(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

const pause = (delay: number) => new Promise((done) => setTimeout(done, delay));

async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!done()) {
    assert.ok(Date.now() < deadline, `waited in vain for: ${what}`);
    await pause(100);
  }
}

/** The PO files of a package tree, with the real VS Code watchers. */
export async function checkTranslations(directory: string): Promise<void> {
  const source = join(directory, "translations", "src", "pkg");
  const definition = join(source, "profiles/default/workflows/demo/definition.xml");
  const french = join(source, "locales/fr/LC_MESSAGES");
  await write(definition, XML);
  await write(join(french, "urban.po"), po({ deposit: "Dépôt (urban)", authorize: "Autoriser" }));
  await write(join(french, "plone.po"), po({ deposit: "Dépôt" }));
  const uri = vscode.Uri.file(definition);

  const memory = new Map<string, unknown>();
  const state: vscode.Memento = {
    keys: () => [...memory.keys()],
    get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
    update: async (key, value) => void memory.set(key, value),
  };
  const warnings: string[] = [];
  const store = new TranslationStore(state, (message) => warnings.push(message));
  const held = store.acquire(uri);
  const translations: DocumentTranslations = held.translations;
  const view = () => translations.translate(entities);
  const textOf = (key: "deposit" | "authorize_FT") =>
    (key === "deposit" ? view()?.states : view()?.transitions)?.[key]?.hits.map(({ text }) => text);

  try {
    await until("the first load", () => view() !== undefined);
    assert.equal(view()!.language, "fr");
    assert.deepEqual(view()!.languages, ["fr"]);
    assert.deepEqual(textOf("deposit"), ["Dépôt", "Dépôt (urban)"]);
    assert.deepEqual(textOf("authorize_FT"), ["Autoriser"]);
    console.log("ok - translations: the locales folder of a package is found, plone.po first");

    await pause(WATCHER_START_MS);
    await write(join(french, "plone.po"), po({ deposit: "Dépôt modifié" }));
    await until("the modification of a .po", () => textOf("deposit")?.[0] === "Dépôt modifié");
    console.log("ok - translations: a modified .po is re-read");

    await write(join(source, "locales/nl/LC_MESSAGES/plone.po"), po({ deposit: "Aanvraag" }));
    await until("a new language", () => view()?.languages.join() === "fr,nl");
    await store.setPreferredLanguage("nl");
    await until("the language change", () => textOf("deposit")?.[0] === "Aanvraag");
    assert.deepEqual(textOf("authorize_FT"), []);
    assert.equal(new TranslationStore(state).preferredLanguage, "nl");
    console.log("ok - translations: an added language is offered, and the choice is stored");

    await rm(join(source, "locales"), { recursive: true });
    await until("the deletion of locales", () => view()?.language === null);
    await pause(WATCHER_START_MS);
    // A closer `locales`, created afterwards.
    const near = join(source, "profiles/locales/fr/LC_MESSAGES/plone.po");
    await write(near, po({ deposit: "Tardif" }));
    await until("the creation of a locales", () => textOf("deposit")?.[0] === "Tardif");
    assert.equal(view()!.language, "fr", "fallback language");
    assert.equal(store.preferredLanguage, "nl", "a fallback does not replace the choice");
    assert.deepEqual(warnings, []);
    console.log("ok - translations: a locales folder deleted, then created afterwards, is followed");
  } finally {
    held.release();
    store.dispose();
  }

  await checkMissingDiagnostics(uri, join(source, "profiles/locales/fr/LC_MESSAGES/plone.po"));
}

/** Validation, without a graph: missing translations are errors. */
async function checkMissingDiagnostics(uri: vscode.Uri, file: string): Promise<void> {
  const missing = () =>
    vscode.languages
      .getDiagnostics(uri)
      .filter(({ source, code }) => source === DIAGNOSTIC_SOURCE && code === "missing-translation");
  const lines = () => missing().map(({ range }) => range.start.line + 1);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  try {
    // `deposit` is translated, not `authorize` (line 6).
    await until("the translation error", () => lines().join() === "6");
    assert.equal(missing()[0]!.severity, vscode.DiagnosticSeverity.Error);
    assert.match(missing()[0]!.message, /Translation not found \(fr\).*authorize/);
    await pause(WATCHER_START_MS);
    await write(file, po({ deposit: "Tardif", authorize: "Autoriser" }));
    await until("the disappearance of the error", () => missing().length === 0);
    console.log("ok - translations: the Problems tab reports missing msgids, and follows the .po");
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
}
