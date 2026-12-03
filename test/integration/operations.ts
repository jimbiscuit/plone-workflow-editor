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

/** Compiled into dist/test/. */
const FIXTURES = resolve(__dirname, "..", "..", "test/fixtures/real");
const BOM = "﻿";

/** Prepared answers: each question must consume one. */
export function scripted(...answers: (string | boolean | undefined)[]) {
  const asked: string[] = [];
  const errors: string[] = [];
  const notices: string[] = [];
  const next = (question: string) => {
    asked.push(question);
    assert.ok(answers.length > 0, `unexpected question: ${question}`);
    return answers.shift();
  };
  const prompts: Prompts = {
    input: async (title, _value, validate) => {
      const answer = next(title) as string | undefined;
      if (answer !== undefined) {
        assert.equal(validate(answer), undefined, `input refused: ${answer}`);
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
      assert.ok(Date.now() < deadline, `render ${count} expected, ${renders.length} received`);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  try {
    await vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE);
    await rendered(1);

    const { context, errors } = scripted("complet");
    const outcome = await runOperation(document, { type: "renameState", key: "complete" }, context);
    assert.deepEqual(errors, []);
    // The arrows leaving the state change key: their bend follows them.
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
    assert.equal(await bytes(file), original, "the file must not be saved");
    await rendered(2);
    console.log("ok - renaming a state updates all its references without saving");

    // The custom editor is the active editor: undo applies to its document.
    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), original, "a single undo must restore everything");
    console.log("ok - a single undo restores the original text");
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
  assert.match(refused.asked[0]!, /Delete state “ended”\?[\s\S]*close/);
  await unchanged({ type: "deleteTransition", key: "close" }, false);
  const missing = await unchanged({ type: "deleteState", key: "absent" });
  assert.match(missing.errors[0]!, /no longer exists/);
  console.log("ok - an abandoned input or confirmation changes nothing");

  // `reopen` leads to technical_analysis; `ended` already offers it.
  const pick = scripted(undefined);
  assert.equal(
    await runOperation(document, { type: "connect", source: "creation", target: "technical_analysis" }, pick.context),
    undefined,
  );
  assert.match(pick.asked[0]!, /\[.*reopen.*Create a transition…\]$/);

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

  // No transition leads to `creation`: only the id is asked.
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
  console.log("ok - linking two states: reuse a transition or create one");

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
  assert.match(failing.errors[0]!, /^Invalid XML at line \d+/);
  assert.equal(document.getText(), broken);
  console.log("ok - on invalid XML, the edit is refused");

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
  assert.match(asked, /^Delete variable “actor”\?\n[\s\S]*standard variable/);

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
  console.log("ok - creating then deleting a variable, with input and confirmation");
}

async function checkLineEndings(directory: string): Promise<void> {
  // CRLF and BOM: multi-line insertions, then a save.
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
  assert.ok(!saved.replace(/\r\n/g, "").includes("\n"), "an LF line ending slipped in");
  console.log("ok - CRLF and BOM: multi-line edits keep the format");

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
  assert.equal(asked.length, 2, "once accepted, the warning must not come back");
  assert.match(asked[0]!, /line endings/);
  assert.equal(await bytes(mixed.file), mixed.original);
  console.log("ok - mixed line endings: a warning before the first edit");

  await vscode.window.showTextDocument(mixed.document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

export const memento = (memory = new Map<string, unknown>()): vscode.Memento => ({
  keys: () => [...memory.keys()],
  get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
  update: async (key, value) => void memory.set(key, value),
});

/** The editor provider, with a simulated webview: message order of an edit. */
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
  new WorkflowEditorProvider(host, new LayoutStore(memento()), translations, new WorkflowsEditorProvider(host, async () => undefined)).resolveCustomTextEditor(
    document,
    panel as unknown as vscode.WebviewPanel,
  );
  // The `.po` load separately: their arrival would otherwise send problems between edits.
  await new Promise((done) => setTimeout(done, 600));

  // The only input, that of ids, is simulated.
  const { input } = vscodePrompts;
  vscodePrompts.input = async () => "nouveau";
  try {
    // Requests in quick succession: each one starts from the text left by the previous one.
    received.fire({ type: "op", request: { type: "createState", position: { x: 5, y: 6 } } });
    received.fire({ type: "op", request: { type: "setState", key: "creation", changes: { title: "Début" } } });
    received.fire({ type: "op", request: { type: "createVariable" } });
    await new Promise((done) => setTimeout(done, 1000));
    await checkSessionDiagnostics(document, sent, received);
  } finally {
    vscodePrompts.input = input;
    disposed.fire();
  }

  // Translations follow each model, after its problems.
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
  console.log("ok - edits are queued; positions, model, problems then selection");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

/** Problems follow the setting without resending the model, and survive invalid XML. */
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
    // A webview recreated on invalid XML.
    const recreated = await since(() => received.fire({ type: "ready" }));
    const types = recreated.map(({ type }) => type).filter((type) => type !== "init");
    assert.deepEqual(types, ["layout", "model", "diagnostics", "translations", "parseError"]);
    assert.ok(ruleIds(recreated.find(({ type }) => type === "diagnostics")).has("missing-permission-map"));
    console.log("ok - the webview receives the problems, as configured, even when recreated on invalid XML");
  } finally {
    await setRules(undefined);
    await pause();
    // The order checks only apply to edits.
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

  const added = await run({ type: "addPermission" }, name, "Create the maps");
  assert.match(added.asked[1]!, /States without a permission-map for it: 13\.[\s\S]*\[Create the maps, Permission only\]/);
  const withMaps = planned(original, { type: "addPermission", name, createMaps: true });
  assert.equal(document.getText(), withMaps);

  await run({ type: "removePermission", name }, undefined);
  assert.equal(document.getText(), withMaps);
  const removed = await run({ type: "removePermission", name }, "Also delete the maps");
  assert.match(removed.asked[0]!, /States that have a permission-map for it: /);
  assert.equal(document.getText(), original);

  await run({ type: "addPermission" }, name, "Permission only");
  // Without a map to remove, a simple confirmation.
  const plain = await run({ type: "removePermission", name }, true);
  assert.doesNotMatch(plain.asked[0]!, /Also delete/);
  assert.equal(document.getText(), original);
  console.log("ok - adding and removing a permission, with or without its permission-maps");

  const parsed = parseXml(original);
  const view = buildView(parsed, buildWorkflow(parsed));
  const [paste] = pasteActions(view, copyState(view, "abandoned"), ["complete", "deposit"]);
  assert.ok(paste?.operation.type === "setPermissionMaps");
  const pasted = await run(paste.operation);
  assert.deepEqual(pasted.asked, []);
  assert.match(pasted.notices[0]!, /undeclared permissions: urban: Add CODT_CODT_Inquiry\.$/);
  const expected = planned(original, paste.operation);
  assert.notEqual(expected, original);
  assert.equal(document.getText(), expected);
  assert.equal(await bytes(file), original, "the file must not be saved");
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), original, "a single undo must revert the whole paste");
  console.log("ok - pasting a state onto two others is undone in a single undo");

  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

/** Two editors of the same provider: what is copied in one arrives in the other. */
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
    new WorkflowsEditorProvider(host, async () => undefined),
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
  assert.deepEqual(first.clipboards(), [], "nothing to send while nothing is copied");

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
  assert.equal(second.clipboards().length, 1, "a closed editor no longer listens");
  assert.equal(third.clipboards().length, 2);
  assert.equal(first.document.getText(), first.original);
  first.close();
  third.close();
  console.log("ok - the permission clipboard is shared between editors");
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
  assert.deepEqual(await store.load(uri), {}, "nothing to write without a stored position");
  await store.save(uri, { abandoned: one, "abandoned#2": two });
  // Renaming the first duplicate: the second one also changes key.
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
  console.log("ok - positions follow renames, without creating a layout file");
}
