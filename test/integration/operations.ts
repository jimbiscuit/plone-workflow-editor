import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { planOperation } from "../../src/core/edit/operations";
import { applyEdits } from "../../src/core/edit/primitives";
import { bendKey } from "../../src/core/layout/positions";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import type { ExtensionToWebview, OperationRequest, WebviewToExtension } from "../../src/core/protocol";
import { DEFINITION_VIEW_TYPE } from "../../src/core/viewType";
import { copyState, pasteActions } from "../../src/core/view/permissions";
import { buildView } from "../../src/core/view/workflowView";
import { parseXml } from "../../src/core/xml/tree";
import {
  type Choice,
  type OperationContext,
  type Prompts,
  runOperation,
  vscodePrompts,
} from "../../src/extension/applyOperation";
import { VALIDATION_SETTING } from "../../src/extension/diagnostics";
import type { ExtensionApi } from "../../src/extension/extension";
import { LAYOUT_SETTING, layoutFileUri, LayoutStore } from "../../src/extension/layoutStore";
import { TranslationStore } from "../../src/extension/translationStore";
import type { EditorHost, RenderedEvent } from "../../src/extension/webviewHtml";
import { WorkflowEditorProvider } from "../../src/extension/workflowEditor";
import { WorkflowsEditorProvider } from "../../src/extension/workflowsEditor";

/** Compilé dans dist/test/. */
const FIXTURES = resolve(__dirname, "..", "..", "test/fixtures/real");
const BOM = "﻿";

/** Réponses préparées : chaque question doit en consommer une. */
export function scripted(...answers: (string | boolean | undefined)[]) {
  const asked: string[] = [];
  const errors: string[] = [];
  const notices: string[] = [];
  const next = (question: string) => {
    asked.push(question);
    assert.ok(answers.length > 0, `question inattendue : ${question}`);
    return answers.shift();
  };
  const prompts: Prompts = {
    input: async (title, _value, validate) => {
      const answer = next(title) as string | undefined;
      if (answer !== undefined) {
        assert.equal(validate(answer), undefined, `saisie refusée : ${answer}`);
      }
      return answer;
    },
    pick: async <T>(title: string, choices: Choice<T>[]) => {
      const answer = next(`${title} [${choices.map(({ label }) => label).join(", ")}]`);
      return choices.find(({ label }) => label === answer)?.value;
    },
    confirm: async (message, detail) => next(`${message}\n${detail}`) === true,
    choose: async <T extends string>(message: string, detail: string, actions: T[]) => {
      const answer = next(`${message}\n${detail} [${actions.join(", ")}]`);
      return actions.find((action) => action === answer);
    },
    info: (message) => void notices.push(message),
    error: (message) => void errors.push(message),
  };
  const context: OperationContext = { prompts, acceptedLineEndings: new Set() };
  return { context, asked, errors, notices };
}

export async function checkOperations(api: ExtensionApi, directory: string): Promise<void> {
  await checkRenameAndUndo(api, directory);
  await checkRequests(directory);
  await checkVariables(directory);
  await checkLineEndings(directory);
  await checkSession(directory);
  await checkPermissions(directory);
  await checkSharedClipboard(directory);
  await checkCarryOver(directory);
}

async function copyFixture(directory: string, name: string, transform = (text: string) => text) {
  const original = transform(await readFile(join(FIXTURES, name, "definition.xml"), "utf8"));
  const file = join(directory, "operations", `${name}-${++copies}`, "workflows", name, "definition.xml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, original);
  const uri = vscode.Uri.file(file);
  return { original, file, uri, document: await vscode.workspace.openTextDocument(uri) };
}
let copies = 0;

const bytes = async (file: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFile(file));

async function checkRenameAndUndo(api: ExtensionApi, directory: string): Promise<void> {
  const { original, file, uri, document } = await copyFixture(directory, "article127_workflow");
  const renders: RenderedEvent[] = [];
  const subscription = api.onDidRender((event) => {
    if (event.uri.toString() === uri.toString()) {
      renders.push(event);
    }
  });
  const rendered = async (count: number) => {
    const deadline = Date.now() + 30_000;
    while (renders.length < count) {
      assert.ok(Date.now() < deadline, `rendu ${count} attendu, ${renders.length} reçu(s)`);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  try {
    await vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE);
    await rendered(1);

    const { context, errors } = scripted("complet");
    const outcome = await runOperation(document, { type: "renameState", key: "complete" }, context);
    assert.deepEqual(errors, []);
    // Les flèches qui partent de l'état changent de clé : leur déviation les suit.
    const exits = ["invalidate_completion", "propose_procedure_choice", "abandon", "make_obsolete"];
    const copies = {
      complet: "complete",
      ...Object.fromEntries(exits.map((id) => [bendKey(`complet>${id}`), bendKey(`complete>${id}`)])),
    };
    assert.deepEqual(outcome, { copies, positions: {}, select: { kind: "state", key: "complet" } });
    const expected = original
      .replace('state_id="complete"', 'state_id="complet"')
      .replaceAll('new_state="complete"', 'new_state="complet"')
      .replace('initial_state="complete"', 'initial_state="complet"');
    assert.equal(document.getText(), expected);
    assert.ok(document.isDirty);
    assert.equal(await bytes(file), original, "le fichier ne doit pas être sauvegardé");
    await rendered(2);
    console.log("ok - renommer un état met à jour toutes ses références sans sauvegarder");

    // L'éditeur personnalisé est l'éditeur actif : l'annulation porte sur son document.
    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), original, "une seule annulation doit tout restaurer");
    console.log("ok - une seule annulation restaure le texte d'origine");
    await vscode.commands.executeCommand("redo");
    assert.equal(document.getText(), expected);
    await vscode.commands.executeCommand("undo");
  } finally {
    subscription.dispose();
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}

async function checkRequests(directory: string): Promise<void> {
  const { original, document } = await copyFixture(directory, "ticket_workflow");
  const unchanged = async (request: OperationRequest, ...answers: (string | boolean | undefined)[]) => {
    const { context, asked, errors } = scripted(...answers);
    assert.equal(await runOperation(document, request, context), undefined);
    assert.equal(document.getText(), original);
    return { asked, errors };
  };

  await unchanged({ type: "createState" }, undefined);
  await unchanged({ type: "renameTransition", key: "close" }, undefined);
  const refused = await unchanged({ type: "deleteState", key: "ended" }, false);
  assert.match(refused.asked[0]!, /Supprimer l'état « ended » \?[\s\S]*close/);
  await unchanged({ type: "deleteTransition", key: "close" }, false);
  const missing = await unchanged({ type: "deleteState", key: "absent" });
  assert.match(missing.errors[0]!, /n'existe plus/);
  console.log("ok - une saisie ou une confirmation abandonnée ne change rien");

  // `reopen` mène à technical_analysis ; `ended` la propose déjà.
  const pick = scripted(undefined);
  assert.equal(
    await runOperation(document, { type: "connect", source: "creation", target: "technical_analysis" }, pick.context),
    undefined,
  );
  assert.match(pick.asked[0]!, /\[.*reopen.*Créer une transition…\]$/);

  const reuse = scripted("reopen");
  await runOperation(document, { type: "connect", source: "creation", target: "technical_analysis" }, reuse.context);
  assert.deepEqual(reuse.errors, []);
  const apply = (text: string, ...operation: Parameters<typeof planOperation>[2][]) =>
    operation.reduce((current, next) => {
      const parsed = parseXml(current);
      return applyEdits(current, planOperation(parsed, buildWorkflow(parsed), next).edits);
    }, text);
  const linked = apply(original, { type: "addExit", source: "creation", transitionKey: "reopen" });
  assert.equal(document.getText(), linked);

  // Aucune transition ne mène à `creation` : seul l'identifiant est demandé.
  const create = scripted("recommencer");
  const outcome = await runOperation(
    document,
    { type: "connect", source: "ended", target: "creation" },
    create.context,
  );
  assert.equal(create.asked.length, 1);
  assert.deepEqual(outcome?.select, { kind: "transition", key: "recommencer" });
  assert.equal(
    document.getText(),
    apply(linked, { type: "createTransition", source: "ended", target: "creation", id: "recommencer" }),
  );
  console.log("ok - relier deux états : réutiliser une transition ou en créer une");

  const positions = scripted("nouveau");
  const created = await runOperation(
    document,
    { type: "createState", position: { x: 10, y: 20 } },
    positions.context,
  );
  assert.deepEqual(created?.positions, { nouveau: { x: 10, y: 20 } });

  const invalid = new vscode.WorkspaceEdit();
  invalid.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
  assert.ok(await vscode.workspace.applyEdit(invalid));
  const broken = document.getText();
  const failing = scripted();
  assert.equal(await runOperation(document, { type: "createState" }, failing.context), undefined);
  assert.match(failing.errors[0]!, /^XML invalide ligne \d+/);
  assert.equal(document.getText(), broken);
  console.log("ok - sur un XML invalide, l'édition est refusée");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function checkVariables(directory: string): Promise<void> {
  const { original, document } = await copyFixture(directory, "ticket_workflow");
  const unchanged = async (request: OperationRequest, answer: string | boolean | undefined) => {
    const { context, asked, errors } = scripted(answer);
    assert.equal(await runOperation(document, request, context), undefined);
    assert.equal(document.getText(), original);
    assert.deepEqual(errors, []);
    return asked[0]!;
  };
  await unchanged({ type: "createVariable" }, undefined);
  const asked = await unchanged({ type: "deleteVariable", key: "actor" }, false);
  assert.match(asked, /^Supprimer la variable « actor » \?\n[\s\S]*variable standard/);

  const create = scripted("motif");
  const outcome = await runOperation(document, { type: "createVariable" }, create.context);
  assert.deepEqual(create.errors, []);
  assert.deepEqual(outcome, { copies: {}, positions: {}, select: { kind: "workflow" }, showVariable: "motif" });
  const parsed = parseXml(original);
  const plan = planOperation(parsed, buildWorkflow(parsed), { type: "createVariable", id: "motif" });
  assert.equal(document.getText(), applyEdits(original, plan.edits));

  const remove = scripted(true);
  await runOperation(document, { type: "deleteVariable", key: "motif" }, remove.context);
  assert.deepEqual(remove.errors, []);
  assert.equal(document.getText(), original);
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("ok - créer puis supprimer une variable, avec saisie et confirmation");
}

async function checkLineEndings(directory: string): Promise<void> {
  // CRLF et BOM : des insertions sur plusieurs lignes, puis une sauvegarde.
  const crlf = await copyFixture(directory, "ticket_workflow", (text) => BOM + text.replace(/\n/g, "\r\n"));
  const requests: [OperationRequest, ...string[]][] = [
    [{ type: "connect", source: "ended", target: "creation" }, "recommencer"],
    [{ type: "duplicateState", key: "creation" }, "copie"],
    [{ type: "setTransition", key: "close", changes: { guard: { roles: ["A", "B"], expression: "x\ny" } } }],
  ];
  const none = scripted();
  for (const [request, ...answers] of requests) {
    const { context, errors } = scripted(...answers);
    context.acceptedLineEndings = none.context.acceptedLineEndings;
    assert.ok(await runOperation(crlf.document, request, context), errors.join());
  }
  const expected = crlf.document.getText();
  assert.ok(await crlf.document.save());
  const saved = await bytes(crlf.file);
  assert.equal(saved, BOM + expected);
  assert.ok(!saved.replace(/\r\n/g, "").includes("\n"), "une fin de ligne LF s'est glissée");
  console.log("ok - CRLF et BOM : les éditions sur plusieurs lignes gardent le format");

  let first = true;
  const mixed = await copyFixture(directory, "ticket_workflow", (text) =>
    text.replace(/\n/g, "\r\n").replace("\r\n", () => (first ? ((first = false), "\n") : "\r\n")),
  );
  const opened = mixed.document.getText();
  const request: OperationRequest = { type: "setWorkflow", changes: { title: "autre" } };
  const { context, asked } = scripted(false, true);
  assert.equal(await runOperation(mixed.document, request, context), undefined);
  assert.equal(mixed.document.getText(), opened);
  assert.ok(await runOperation(mixed.document, request, context));
  assert.ok(await runOperation(mixed.document, { type: "setWorkflow", changes: { title: "encore" } }, context));
  assert.equal(asked.length, 2, "après acceptation, l'avertissement ne doit pas revenir");
  assert.match(asked[0]!, /fins de ligne/);
  assert.equal(await bytes(mixed.file), mixed.original);
  console.log("ok - fins de ligne mélangées : un avertissement avant la première édition");

  await vscode.window.showTextDocument(mixed.document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

const memento = (memory = new Map<string, unknown>()): vscode.Memento => ({
  keys: () => [...memory.keys()],
  get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
  update: async (key, value) => void memory.set(key, value),
});

/** Le fournisseur d'éditeur, avec une webview simulée : ordre des messages d'une édition. */
async function checkSession(directory: string): Promise<void> {
  const { document, original } = await copyFixture(directory, "ticket_workflow");
  const sent: ExtensionToWebview[] = [];
  const received = new vscode.EventEmitter<WebviewToExtension>();
  const disposed = new vscode.EventEmitter<void>();
  const webview = {
    options: {},
    html: "",
    cspSource: "test:",
    asWebviewUri: (uri: vscode.Uri) => uri,
    postMessage: async (message: ExtensionToWebview) => (sent.push(message), true),
    onDidReceiveMessage: received.event,
  };
  const panel = { webview, onDidDispose: disposed.event, onDidChangeViewState: new vscode.EventEmitter().event };
  const host: EditorHost = {
    extensionUri: vscode.Uri.file(directory),
    webviewReady: new vscode.EventEmitter(),
    rendered: new vscode.EventEmitter(),
  };
  const translations = new TranslationStore(memento());
  new WorkflowEditorProvider(host, new LayoutStore(memento()), translations, new WorkflowsEditorProvider(host)).resolveCustomTextEditor(
    document,
    panel as unknown as vscode.WebviewPanel,
  );
  // Les `.po` se chargent à part : leur arrivée enverrait sinon des anomalies entre les éditions.
  await new Promise((done) => setTimeout(done, 600));

  // La seule saisie, celle des identifiants, est simulée.
  const { input } = vscodePrompts;
  vscodePrompts.input = async () => "nouveau";
  try {
    // Des demandes coup sur coup : chacune part du texte laissé par la précédente.
    received.fire({ type: "op", request: { type: "createState", position: { x: 5, y: 6 } } });
    received.fire({ type: "op", request: { type: "setState", key: "creation", changes: { title: "Début" } } });
    received.fire({ type: "op", request: { type: "createVariable" } });
    await new Promise((done) => setTimeout(done, 1000));
    await checkSessionDiagnostics(document, sent, received);
  } finally {
    vscodePrompts.input = input;
    disposed.fire();
  }

  // Les traductions suivent chaque modèle, après ses anomalies.
  sent.forEach(({ type }, at) => assert.equal(sent[at + 1]?.type === "translations", type === "diagnostics"));
  const messages = sent.filter(({ type }) => type !== "translations");
  const types = messages.map(({ type }) => type);
  assert.deepEqual(types.slice(0, 4), ["nodePositions", "model", "diagnostics", "select"]);
  types.forEach((type, at) => assert.equal(types[at + 1] === "diagnostics", type === "model"));
  assert.deepEqual(
    types.filter((type) => type !== "model" && type !== "diagnostics"),
    ["nodePositions", "select", "nodePositions", "nodePositions", "select", "showVariable"],
  );
  assert.deepEqual(
    messages.find(({ type }) => type === "showVariable"),
    { type: "showVariable", key: "nouveau" },
  );
  assert.deepEqual(messages[0], { type: "nodePositions", copies: {}, positions: { nouveau: { x: 5, y: 6 } } });
  assert.deepEqual(messages[3], { type: "select", ref: { kind: "state", key: "nouveau" } });
  const last = sent.filter((message) => message.type === "model").at(-1)!;
  const creation = last.view.states.find(({ key }) => key === "creation")!;
  assert.equal(creation.title, "Début");
  assert.ok(last.view.states.some(({ key }) => key === "nouveau"));
  assert.ok(last.view.variables.some(({ key }) => key === "nouveau"));
  assert.notEqual(document.getText(), original);
  console.log("ok - les éditions passent en file ; positions, modèle, anomalies puis sélection");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

/** Les anomalies suivent le réglage sans renvoyer le modèle, et survivent à un XML invalide. */
async function checkSessionDiagnostics(
  document: vscode.TextDocument,
  sent: ExtensionToWebview[],
  received: vscode.EventEmitter<WebviewToExtension>,
): Promise<void> {
  const pause = () => new Promise((done) => setTimeout(done, 600));
  const before = sent.length;
  const since = async (action: () => unknown) => {
    const from = sent.length;
    await action();
    await pause();
    return sent.slice(from);
  };
  const ruleIds = (message: ExtensionToWebview | undefined) => {
    assert.ok(message?.type === "diagnostics");
    return new Set(message.problems.map(({ ruleId }) => ruleId));
  };
  const setRules = (rules: Record<string, string> | undefined) =>
    vscode.workspace.getConfiguration().update(VALIDATION_SETTING, rules, vscode.ConfigurationTarget.Global);

  try {
    const silenced = await since(() => setRules({ "undeclared-permission": "off" }));
    assert.deepEqual(silenced.map(({ type }) => type), ["diagnostics"]);
    assert.ok(!ruleIds(silenced[0]).has("undeclared-permission"));

    await since(async () => {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
      assert.ok(await vscode.workspace.applyEdit(edit));
    });
    // Une webview recréée sur un XML invalide.
    const recreated = await since(() => received.fire({ type: "ready" }));
    const types = recreated.map(({ type }) => type).filter((type) => type !== "init");
    assert.deepEqual(types, ["layout", "model", "diagnostics", "translations", "parseError"]);
    assert.ok(ruleIds(recreated.find(({ type }) => type === "diagnostics")).has("missing-permission-map"));
    console.log("ok - la webview reçoit les anomalies, au réglage près, même recréée sur un XML invalide");
  } finally {
    await setRules(undefined);
    await pause();
    // Les vérifications d'ordre ne portent que sur les éditions.
    sent.length = before;
  }
}

const planned = (text: string, ...operations: Parameters<typeof planOperation>[2][]) =>
  operations.reduce((current, next) => {
    const parsed = parseXml(current);
    return applyEdits(current, planOperation(parsed, buildWorkflow(parsed), next).edits);
  }, text);

async function checkPermissions(directory: string): Promise<void> {
  const { original, file, document } = await copyFixture(directory, "article127_workflow");
  await vscode.window.showTextDocument(document);
  const run = async (request: OperationRequest, ...answers: (string | boolean | undefined)[]) => {
    const script = scripted(...answers);
    const outcome = await runOperation(document, request, script.context);
    assert.deepEqual(script.errors, []);
    return { ...script, outcome };
  };
  const name = "zz: Nouvelle permission";

  await run({ type: "addPermission" }, undefined);
  await run({ type: "addPermission" }, name, undefined);
  assert.equal(document.getText(), original);

  const added = await run({ type: "addPermission" }, name, "Créer les maps");
  assert.match(added.asked[1]!, /États sans permission-map pour elle : 13\.[\s\S]*\[Créer les maps, Permission seule\]/);
  const withMaps = planned(original, { type: "addPermission", name, createMaps: true });
  assert.equal(document.getText(), withMaps);

  await run({ type: "removePermission", name }, undefined);
  assert.equal(document.getText(), withMaps);
  const removed = await run({ type: "removePermission", name }, "Supprimer aussi les maps");
  assert.match(removed.asked[0]!, /États qui ont une permission-map pour elle : /);
  assert.equal(document.getText(), original);

  await run({ type: "addPermission" }, name, "Permission seule");
  // Sans map à retirer, une simple confirmation.
  const plain = await run({ type: "removePermission", name }, true);
  assert.doesNotMatch(plain.asked[0]!, /Supprimer aussi/);
  assert.equal(document.getText(), original);
  console.log("ok - ajouter et supprimer une permission, avec ou sans ses permission-maps");

  const parsed = parseXml(original);
  const view = buildView(parsed, buildWorkflow(parsed));
  const [paste] = pasteActions(view, copyState(view, "abandoned"), ["complete", "deposit"]);
  assert.ok(paste?.operation.type === "setPermissionMaps");
  const pasted = await run(paste.operation);
  assert.deepEqual(pasted.asked, []);
  assert.match(pasted.notices[0]!, /non déclarées : urban: Add CODT_CODT_Inquiry\.$/);
  const expected = planned(original, paste.operation);
  assert.notEqual(expected, original);
  assert.equal(document.getText(), expected);
  assert.equal(await bytes(file), original, "le fichier ne doit pas être sauvegardé");
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), original, "une seule annulation doit défaire tout le collage");
  console.log("ok - coller un état sur deux autres se défait en une seule annulation");

  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

/** Deux éditeurs du même fournisseur : ce qui est copié dans l'un arrive dans l'autre. */
async function checkSharedClipboard(directory: string): Promise<void> {
  const host: EditorHost = {
    extensionUri: vscode.Uri.file(directory),
    webviewReady: new vscode.EventEmitter(),
    rendered: new vscode.EventEmitter(),
  };
  const provider = new WorkflowEditorProvider(
    host,
    new LayoutStore(memento()),
    new TranslationStore(memento()),
    new WorkflowsEditorProvider(host),
  );
  const open = async (name: string) => {
    const { document, original } = await copyFixture(directory, name);
    const sent: ExtensionToWebview[] = [];
    const received = new vscode.EventEmitter<WebviewToExtension>();
    const disposed = new vscode.EventEmitter<void>();
    const webview = {
      options: {},
      html: "",
      cspSource: "test:",
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async (message: ExtensionToWebview) => (sent.push(message), true),
      onDidReceiveMessage: received.event,
    };
    provider.resolveCustomTextEditor(document, {
      webview,
      onDidDispose: disposed.event,
      onDidChangeViewState: new vscode.EventEmitter().event,
    } as unknown as vscode.WebviewPanel);
    const send = async (message: WebviewToExtension) => {
      received.fire(message);
      await new Promise((done) => setTimeout(done, 300));
    };
    const clipboards = () => sent.flatMap((message) => (message.type === "clipboard" ? [message.clipboard] : []));
    return { document, original, send, clipboards, close: () => disposed.fire() };
  };

  const first = await open("ticket_workflow");
  const second = await open("article127_workflow");
  await first.send({ type: "ready" });
  assert.deepEqual(first.clipboards(), [], "rien à envoyer tant que rien n'est copié");

  const parsed = parseXml(first.original);
  const view = buildView(parsed, buildWorkflow(parsed));
  const copied = copyState(view, view.states[0]!.key)!;
  await first.send({ type: "copy", clipboard: copied });
  assert.deepEqual(first.clipboards(), [copied]);
  assert.deepEqual(second.clipboards(), [copied]);

  const third = await open("ticket_workflow");
  await third.send({ type: "ready" });
  assert.deepEqual(third.clipboards(), [copied]);

  second.close();
  await first.send({ type: "copy", clipboard: copied });
  assert.equal(second.clipboards().length, 1, "un éditeur fermé n'écoute plus");
  assert.equal(third.clipboards().length, 2);
  assert.equal(first.document.getText(), first.original);
  first.close();
  third.close();
  console.log("ok - le presse-papiers des permissions est partagé entre les éditeurs");
}

async function checkCarryOver(directory: string): Promise<void> {
  const folder = join(directory, "carry-over");
  await mkdir(folder);
  const uri = vscode.Uri.file(join(folder, "definition.xml"));
  const file = layoutFileUri(uri).fsPath;
  const store = new LayoutStore(memento(), assert.fail);
  const setMode = (mode: string | undefined) =>
    vscode.workspace.getConfiguration().update(LAYOUT_SETTING, mode, vscode.ConfigurationTarget.Global);
  const one = { x: 1, y: 1 };
  const two = { x: 2, y: 2 };

  await store.carryOver(uri, { b: "a" }, { c: two });
  assert.deepEqual(await store.load(uri), {}, "rien à écrire sans position mémorisée");
  await store.save(uri, { abandoned: one, "abandoned#2": two });
  // Renommer le premier doublon : le second change aussi de clé.
  await store.carryOver(uri, { x: "abandoned", abandoned: "abandoned#2" }, {});
  assert.deepEqual(await store.load(uri), { x: one, abandoned: two, "abandoned#2": two });

  try {
    await setMode("file");
    await store.carryOver(uri, {}, { c: one });
    await assert.rejects(stat(file), { code: "ENOENT" });
    await store.save(uri, { a: one });
    await store.carryOver(uri, { b: "a" }, { c: two });
    assert.deepEqual(await store.load(uri), { a: one, b: one, c: two });
  } finally {
    await setMode(undefined);
  }
  console.log("ok - les positions suivent les renommages, sans créer de fichier de layout");
}
