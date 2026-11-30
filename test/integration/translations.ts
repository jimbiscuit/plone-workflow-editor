import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { DIAGNOSTIC_SOURCE } from "../../src/extension/diagnostics";
import { type DocumentTranslations, TranslationStore } from "../../src/extension/translationStore";

const TIMEOUT_MS = 30_000;
/** La surveillance d'un dossier démarre à retardement. */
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
    assert.ok(Date.now() < deadline, `attendu en vain : ${what}`);
    await pause(100);
  }
}

/** Les fichiers PO d'une arborescence de paquet, avec les vrais surveillants de VS Code. */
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
    await until("le premier chargement", () => view() !== undefined);
    assert.equal(view()!.language, "fr");
    assert.deepEqual(view()!.languages, ["fr"]);
    assert.deepEqual(textOf("deposit"), ["Dépôt", "Dépôt (urban)"]);
    assert.deepEqual(textOf("authorize_FT"), ["Autoriser"]);
    console.log("ok - traductions : le dossier locales d'un paquet est trouvé, plone.po d'abord");

    await pause(WATCHER_START_MS);
    await write(join(french, "plone.po"), po({ deposit: "Dépôt modifié" }));
    await until("la modification d'un .po", () => textOf("deposit")?.[0] === "Dépôt modifié");
    console.log("ok - traductions : un .po modifié est relu");

    await write(join(source, "locales/nl/LC_MESSAGES/plone.po"), po({ deposit: "Aanvraag" }));
    await until("une nouvelle langue", () => view()?.languages.join() === "fr,nl");
    await store.setPreferredLanguage("nl");
    await until("le changement de langue", () => textOf("deposit")?.[0] === "Aanvraag");
    assert.deepEqual(textOf("authorize_FT"), []);
    assert.equal(new TranslationStore(state).preferredLanguage, "nl");
    console.log("ok - traductions : une langue ajoutée est proposée, et le choix est mémorisé");

    await rm(join(source, "locales"), { recursive: true });
    await until("la suppression de locales", () => view()?.language === null);
    await pause(WATCHER_START_MS);
    // Un `locales` plus proche, créé après coup.
    const near = join(source, "profiles/locales/fr/LC_MESSAGES/plone.po");
    await write(near, po({ deposit: "Tardif" }));
    await until("la création d'un locales", () => textOf("deposit")?.[0] === "Tardif");
    assert.equal(view()!.language, "fr", "langue de repli");
    assert.equal(store.preferredLanguage, "nl", "un repli ne remplace pas le choix");
    assert.deepEqual(warnings, []);
    console.log("ok - traductions : un dossier locales supprimé, puis créé après coup, est suivi");
  } finally {
    held.release();
    store.dispose();
  }

  await checkMissingDiagnostics(uri, join(source, "profiles/locales/fr/LC_MESSAGES/plone.po"));
}

/** La validation, sans graphe : les traductions introuvables sont des erreurs. */
async function checkMissingDiagnostics(uri: vscode.Uri, file: string): Promise<void> {
  const missing = () =>
    vscode.languages
      .getDiagnostics(uri)
      .filter(({ source, code }) => source === DIAGNOSTIC_SOURCE && code === "missing-translation");
  const lines = () => missing().map(({ range }) => range.start.line + 1);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  try {
    // `deposit` est traduit, pas `authorize` (ligne 6).
    await until("l'erreur de traduction", () => lines().join() === "6");
    assert.equal(missing()[0]!.severity, vscode.DiagnosticSeverity.Error);
    assert.match(missing()[0]!.message, /Traduction introuvable \(fr\).*authorize/);
    await pause(WATCHER_START_MS);
    await write(file, po({ deposit: "Tardif", authorize: "Autoriser" }));
    await until("la disparition de l'erreur", () => missing().length === 0);
    console.log("ok - traductions : l'onglet Problèmes signale les msgid absents, et suit les .po");
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
}
