import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { copyDefinition, skeletonDefinition } from "../../src/core/edit/newWorkflow";
import { applyEdits } from "../../src/core/edit/primitives";
import { planWorkflowsOperation, type WorkflowsOperation } from "../../src/core/edit/workflowsOperations";
import { buildWorkflowTool } from "../../src/core/model/workflows";
import type { ExtensionToWebview, WebviewToExtension, WorkflowsRequest } from "../../src/core/protocol";
import { DEFINITION_VIEW_TYPE, WORKFLOWS_VIEW_TYPE } from "../../src/core/viewType";
import { parseXml } from "../../src/core/xml/tree";
import { vscodePrompts } from "../../src/extension/applyOperation";
import { runWorkflowsOperation, type WorkflowsContext } from "../../src/extension/applyWorkflowsOperation";
import {
  definitionStatus,
  findDefinitions,
  findWorkflowsXml,
  folderName,
  openWorkflow,
} from "../../src/extension/definitionLocator";
import { registerDiagnostics } from "../../src/extension/diagnostics";
import type { ExtensionApi } from "../../src/extension/extension";
import { TranslationStore } from "../../src/extension/translationStore";
import type { EditorHost, RenderedEvent } from "../../src/extension/webviewHtml";
import { WorkflowsEditorProvider } from "../../src/extension/workflowsEditor";
import { memento, scripted } from "./operations";

/** Compiled into dist/test/. */
const FIXTURES = resolve(__dirname, "..", "..", "test/fixtures/real");
const BOM = "\uFEFF";
const OTHER = "$(edit) Other id…";
const NONE = "$(circle-slash) No workflow";
const SKELETON = "$(file) Empty skeleton";

const assign = (key: string, from: string | null, to: string | null) =>
  ({ type: "assignType", key, from, to }) as const;

/** The text the core gives for a sequence of operations, without memory of shapes. */
const planned = (text: string, ...operations: WorkflowsOperation[]) =>
  operations.reduce((current, operation) => {
    const parsed = parseXml(current);
    return applyEdits(current, planWorkflowsOperation(parsed, buildWorkflowTool(parsed), operation).edits);
  }, text);

/** The lines removed and added between two texts, as `git diff` would show them. */
function lineDiff(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) {
    end++;
  }
  return { removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end) };
}

const bytes = async (file: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFile(file));

const present = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

async function write(file: string, content: string): Promise<vscode.Uri> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return vscode.Uri.file(file);
}

/** A profile: the real `workflows.xml`, with the definition of `ticket_workflow` next to it. */
async function profile(directory: string, name: string, transform = (text: string) => text) {
  const root = join(directory, "workflows-xml", name);
  const original = transform(await readFile(join(FIXTURES, "workflows.xml"), "utf8"));
  const definition = await readFile(join(FIXTURES, "ticket_workflow", "definition.xml"), "utf8");
  const file = join(root, "profiles", "default", "workflows.xml");
  const uri = await write(file, original);
  const local = await write(join(dirname(file), "workflows", "ticket_workflow", "definition.xml"), definition);
  const elsewhere = (profileName: string, folder: string) =>
    write(join(root, "profiles", profileName, "workflows", folder, "definition.xml"), definition);
  return { root, file, uri, original, local, elsewhere, document: await vscode.workspace.openTextDocument(uri) };
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `attendu : ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

export async function checkWorkflows(api: ExtensionApi, directory: string): Promise<void> {
  await checkEditAndUndo(api, directory);
  await checkSavedDiff(directory);
  await checkRequests(directory);
  await checkCreation(directory);
  await checkDeletion(directory);
  await checkForgottenProblems(directory);
  await checkLocator(directory);
  await checkSession(directory);
  await checkWorkflowsLocator(directory);
  await checkShow(directory);
}

/** A context with prepared answers; the memory of shapes lasts like that of an editor. */
function contextFor(uri: vscode.Uri) {
  const shapes = new Map<string, string>();
  return (...answers: (string | boolean | undefined)[]) => {
    const script = scripted(...answers);
    const context: WorkflowsContext = {
      ...script.context,
      shapes,
      definitions: () => findDefinitions(uri, async () => []),
      forgetDefinition: async () => undefined,
    };
    return { ...script, context };
  };
}

async function checkEditAndUndo(api: ExtensionApi, directory: string): Promise<void> {
  const { uri, file, original, document } = await profile(directory, "annulation");
  const renders: RenderedEvent[] = [];
  const subscription = api.onDidRender((event) => {
    if (event.uri.toString() === uri.toString()) {
      renders.push(event);
    }
  });
  try {
    await vscode.commands.executeCommand("vscode.openWith", uri, WORKFLOWS_VIEW_TYPE);
    await waitFor(() => renders.length > 0, "the view");
    assert.deepEqual([renders[0]!.nodes, renders[0]!.edges], [32, 32]);
    console.log("ok - the workflows.xml view receives the 32 types and their workflow");

    const script = contextFor(uri)();
    await runWorkflowsOperation(document, assign("Ticket", "ticket_workflow", null), script.context);
    assert.deepEqual(script.errors, []);
    const expected = planned(original, assign("Ticket", "ticket_workflow", null));
    assert.equal(document.getText(), expected);
    assert.ok(document.isDirty);
    assert.equal(await readFile(file, "utf8"), original, "the file must not be saved");
    await waitFor(() => renders.at(-1)!.edges === 31, "the new view");

    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), original, "a single undo must restore everything");
    await vscode.commands.executeCommand("redo");
    assert.equal(document.getText(), expected);
    await vscode.commands.executeCommand("undo");
    console.log("ok - workflows.xml: one move, one undo, no save");
  } finally {
    subscription.dispose();
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}

/** What `git diff` would see: the bytes of the saved file. */
async function checkSavedDiff(directory: string): Promise<void> {
  const variants: [string, (text: string) => string][] = [
    ["lf", (text) => text],
    ["bom-crlf", (text) => BOM + text.replace(/\n/g, "\r\n")],
  ];
  for (const [name, transform] of variants) {
    const { uri, file, original, document } = await profile(directory, `disque-${name}`, transform);
    const context = contextFor(uri);
    const apply = async (request: WorkflowsRequest) => {
      const script = context();
      await runWorkflowsOperation(document, request, script.context);
      assert.deepEqual(script.errors, []);
      assert.ok(await document.save());
      return lineDiff(original, await bytes(file));
    };
    const trimmed = ({ removed, added }: ReturnType<typeof lineDiff>) => ({
      removed: removed.map((line) => line.trim()),
      added: added.map((line) => line.trim()),
    });

    // `RoadDecree` is written `/>` whereas most others have ` />`.
    assert.deepEqual(trimmed(await apply(assign("RoadDecree", "roaddecree_workflow", "cu2_workflow"))), {
      removed: ['<bound-workflow workflow_id="roaddecree_workflow"/>'],
      added: ['<bound-workflow workflow_id="cu2_workflow"/>'],
    });
    assert.deepEqual(trimmed(await apply(assign("RoadDecree", "cu2_workflow", null))), {
      removed: ['<bound-workflow workflow_id="roaddecree_workflow"/>'],
      added: [],
    });
    await apply(assign("RoadDecree", null, "ticket_workflow"));
    await apply(assign("RoadDecree", "ticket_workflow", "roaddecree_workflow"));
    assert.equal(await bytes(file), original, `${name}: a round trip must leave no diff`);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  }
  console.log("ok - saved file: one line per move, no diff after a round trip (LF, CRLF + BOM)");
}

async function checkRequests(directory: string): Promise<void> {
  const { uri, original, document } = await profile(directory, "demandes");
  const context = contextFor(uri);
  const run = async (request: WorkflowsRequest, ...answers: (string | boolean | undefined)[]) => {
    const script = context(...answers);
    await runWorkflowsOperation(document, request, script.context);
    return script;
  };
  const move = { type: "moveType", key: "Ticket", from: "ticket_workflow" } as const;

  for (const [request, ...answers] of [
    [move, undefined],
    [move, OTHER, undefined],
    [{ type: "addType" }, undefined],
    [{ type: "addType" }, "N", undefined],
    [{ type: "addType", workflowId: "ticket_workflow" }, undefined],
    [{ type: "removeType", key: "Ticket" }, false],
  ] satisfies [WorkflowsRequest, ...(string | boolean | undefined)[]][]) {
    const { errors } = await run(request, ...answers);
    assert.deepEqual(errors, []);
    assert.equal(document.getText(), original);
  }

  const first = await run(move, "cu2_workflow");
  // The referenced workflows and those of the profile are offered, not today's one.
  assert.match(first.asked[0]!, /activation_workflow/);
  assert.doesNotMatch(first.asked[0]!, /[[ ]ticket_workflow[,\]]/);
  assert.equal(document.getText(), planned(original, assign("Ticket", "ticket_workflow", "cu2_workflow")));
  const second = await run({ type: "moveType", key: "Ticket", from: "cu2_workflow" }, NONE);
  assert.deepEqual(second.errors, []);
  await run({ type: "moveType", key: "Ticket", from: null }, "ticket_workflow");
  assert.equal(document.getText(), original);

  // The same request a second time: the XML changed, nothing moves.
  await run(assign("Ticket", "ticket_workflow", "cu2_workflow"));
  const moved = document.getText();
  const stale = await run(assign("Ticket", "ticket_workflow", null));
  assert.match(stale.errors[0]!, /no longer exists/);
  assert.equal(document.getText(), moved);
  await run(assign("Ticket", "cu2_workflow", "ticket_workflow"));

  let expected = original;
  const step = async (request: WorkflowsRequest, operation: WorkflowsOperation, ...answers: (string | boolean)[]) => {
    const script = await run(request, ...answers);
    assert.deepEqual(script.errors, []);
    expected = planned(expected, operation);
    assert.equal(document.getText(), expected, request.type);
    return script;
  };
  await step({ type: "addType" }, { type: "addType", typeId: "News Item", workflowId: null }, "News Item", NONE);
  const setDefault = { type: "setDefault", from: null, to: "ticket_workflow" } as const;
  await step(setDefault, setDefault);
  const unsetDefault = { type: "setDefault", from: "ticket_workflow", to: null } as const;
  await step(unsetDefault, unsetDefault);
  const removal = await step({ type: "removeType", key: "News Item" }, { type: "removeType", key: "News Item" }, true);
  assert.match(removal.asked[0]!, /Delete type “News Item”[\s\S]*No bound workflow\./);
  await step(
    { type: "addType", workflowId: "cu2_workflow" },
    { type: "addType", typeId: "N", workflowId: "cu2_workflow" },
    "N",
  );
  await step({ type: "removeType", key: "N" }, { type: "removeType", key: "N" }, true);
  assert.equal(expected, original);
  console.log("ok - move, add, delete: each request only changes the targeted lines");

  // The XML changes during the confirmation.
  const script = context();
  script.context.prompts.confirm = async () => {
    const edit = new vscode.WorkspaceEdit();
    const parsed = parseXml(document.getText());
    const [changed] = planWorkflowsOperation(parsed, buildWorkflowTool(parsed), {
      ...assign("Ticket", "ticket_workflow", "entre_temps"),
    }).edits;
    const range = new vscode.Range(document.positionAt(changed!.start), document.positionAt(changed!.end));
    edit.replace(document.uri, range, changed!.newText);
    assert.ok(await vscode.workspace.applyEdit(edit));
    return true;
  };
  await runWorkflowsOperation(document, { type: "removeType", key: "Ticket" }, script.context);
  assert.match(script.errors[0]!, /changed during the confirmation/);
  assert.ok(document.getText().includes('type_id="Ticket"'));

  const invalid = new vscode.WorkspaceEdit();
  invalid.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
  assert.ok(await vscode.workspace.applyEdit(invalid));
  const broken = document.getText();
  for (const request of [{ type: "addType" }, { type: "createWorkflow" }] as const) {
    const failing = await run(request);
    assert.match(failing.errors[0]!, /^Invalid XML at line \d+: fix it before editing the workflows\./);
  }
  assert.equal(document.getText(), broken);
  console.log("ok - workflows.xml: refused if the XML changed or is not valid");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function checkCreation(directory: string): Promise<void> {
  const { uri, file, original, local, document } = await profile(directory, "creation");
  const workflows = join(dirname(file), "workflows");
  const definition = (id: string) => join(workflows, id, "definition.xml");
  const context = contextFor(uri);
  const create = async (...answers: (string | undefined)[]) => {
    const script = context(...answers);
    const outcome = await runWorkflowsOperation(document, { type: "createWorkflow" }, script.context);
    return { ...script, outcome };
  };

  for (const answers of [[undefined], ["abandon_workflow", undefined]]) {
    const { errors, outcome } = await create(...answers);
    assert.deepEqual([errors, outcome], [[], {}]);
  }
  assert.deepEqual(await readdir(workflows), ["ticket_workflow"]);
  assert.equal(document.getText(), original);

  // The input refuses a declared id, a busy folder and a path.
  const refusals = context();
  refusals.context.prompts.input = async (_title, _value, validate) => {
    assert.match(validate("cu2_workflow")!, /already declared/);
    assert.match(validate("..")!, /Id: /);
    assert.match(validate("a/b")!, /Id: /);
    assert.equal(validate("nouveau_workflow"), undefined);
    return undefined;
  };
  await runWorkflowsOperation(document, { type: "createWorkflow" }, refusals.context);

  const skeleton = await create("nouveau_workflow", SKELETON);
  assert.deepEqual([skeleton.errors, skeleton.outcome], [[], { created: "nouveau_workflow" }]);
  assert.match(skeleton.asked[1]!, /Empty skeleton, \$\(copy\) Copy of ticket_workflow/);
  assert.equal(await bytes(definition("nouveau_workflow")), skeletonDefinition("nouveau_workflow", "\n"));
  const declared = planned(original, { type: "declareWorkflow", workflowId: "nouveau_workflow" });
  assert.equal(document.getText(), declared);
  assert.ok(document.isDirty);
  assert.equal(await bytes(file), original, "workflows.xml must not be saved");
  assert.ok(await document.save());
  assert.deepEqual(lineDiff(original, await bytes(file)), {
    removed: [],
    added: [' <object name="nouveau_workflow" meta_type="Workflow"/>'],
  });
  console.log("ok - creating a workflow: the file is written, and a single line is added to workflows.xml");

  await openWorkflow(
    await findDefinitions(uri, async () => []),
    "nouveau_workflow",
    scripted().context.prompts,
  );
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  assert.ok(input instanceof vscode.TabInputCustom && input.viewType === DEFINITION_VIEW_TYPE);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");

  // A copy, from a folder that also contains scripts.
  await mkdir(join(workflows, "ticket_workflow", "scripts"));
  const source = await bytes(local.fsPath);
  const copied = await create("copie_workflow", "$(copy) Copy of ticket_workflow");
  assert.deepEqual(copied.errors, []);
  assert.equal(await bytes(definition("copie_workflow")), copyDefinition(source, "copie_workflow"));
  assert.match(copied.notices[0]!, /Only definition\.xml was copied.*scripts/);
  assert.deepEqual(await readdir(join(workflows, "copie_workflow")), ["definition.xml"]);
  assert.equal(await bytes(local.fsPath), source, "the source must not change");

  // A source that is open and modified is copied as the editor shows it.
  const opened = await vscode.workspace.openTextDocument(local);
  const change = new vscode.WorkspaceEdit();
  change.insert(local, new vscode.Position(1, 0), "<!-- not saved yet -->\n");
  assert.ok(await vscode.workspace.applyEdit(change));
  await create("brouillon_workflow", "$(copy) Copy of ticket_workflow");
  assert.equal(await bytes(definition("brouillon_workflow")), copyDefinition(opened.getText(), "brouillon_workflow"));
  await vscode.window.showTextDocument(opened);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("ok - copying a workflow: only the root changes, and files not copied are reported");

  // Nothing is overwritten, even if the file appears during the inputs.
  const before = document.getText();
  const race = context("course_workflow");
  race.context.prompts.pick = async (_title, choices) => {
    await write(definition("course_workflow"), "to keep");
    return choices[0]!.value;
  };
  await runWorkflowsOperation(document, { type: "createWorkflow" }, race.context);
  assert.match(race.errors[0]!, /already exists: nothing is overwritten/);
  assert.equal(await bytes(definition("course_workflow")), "to keep");
  assert.equal(document.getText(), before);

  // The declaration fails: what has just been created disappears.
  const failing = context("echec_workflow", SKELETON);
  failing.context.apply = async () => {
    throw new Error("write refused");
  };
  assert.deepEqual(await runWorkflowsOperation(document, { type: "createWorkflow" }, failing.context), {});
  assert.match(failing.errors[0]!, /write refused/);
  assert.equal(await present(join(workflows, "echec_workflow")), false);
  assert.ok(await present(definition("ticket_workflow")));

  // An unreadable source: no file.
  await write(definition("casse_workflow"), "<dc-workflow>");
  const broken = await create("depuis_casse", "$(copy) Copy of casse_workflow");
  assert.match(broken.errors[0]!, /casse_workflow\/definition\.xml is not a readable workflow \(line 1\)/);
  assert.equal(await present(join(workflows, "depuis_casse")), false);
  assert.equal(document.getText(), before);
  console.log("ok - refused or failed creation: nothing is overwritten and nothing remains");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function checkLocator(directory: string): Promise<void> {
  const { uri, local, elsewhere } = await profile(directory, "localisation");
  const copy = await elsewhere("autre", "ticket_workflow");
  const first = await elsewhere("autre", "address_workflow");
  const second = await elsewhere("testing", "address_workflow");
  // Without an open folder, the VS Code search would find nothing: it is simulated.
  const definitions = await findDefinitions(uri, async () => [second, local, copy, first]);
  assert.deepEqual(
    ["ticket_workflow", "address_workflow", "activation_workflow", "..", "../default/workflows/ticket_workflow"].map(
      (id) => definitionStatus(definitions, id),
    ),
    ["profile", "workspace", "missing", "missing", "missing"],
  );
  assert.equal(folderName("My Workflow"), "My_Workflow");
  assert.equal(folderName("a\\b"), undefined);

  const activeFile = () => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputCustom);
    assert.equal(input.viewType, DEFINITION_VIEW_TYPE);
    return input.uri.toString();
  };
  // The file of the same profile wins, without asking anything.
  await openWorkflow(definitions, "ticket_workflow", scripted().context.prompts);
  assert.equal(activeFile(), local.toString());
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");

  const choice = scripted(vscode.workspace.asRelativePath(second));
  await openWorkflow(definitions, "address_workflow", choice.context.prompts);
  assert.equal(choice.asked.length, 1);
  assert.equal(activeFile(), second.toString());
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");

  const missing = scripted();
  await openWorkflow(definitions, "activation_workflow", missing.context.prompts);
  assert.match(missing.notices[0]!, /No definition\.xml found for “activation_workflow”/);
  assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, undefined);
  console.log("ok - a workflow opens from its profile, otherwise from the open folder");
}

/** The messages sent to the webview, and the watching of definitions. */
async function checkSession(directory: string): Promise<void> {
  const { uri, local, document } = await profile(directory, "session");
  const sent: ExtensionToWebview[] = [];
  const received = new vscode.EventEmitter<WebviewToExtension>();
  const disposed = new vscode.EventEmitter<void>();
  const webview = {
    options: {},
    html: "",
    cspSource: "test:",
    asWebviewUri: (target: vscode.Uri) => target,
    postMessage: async (message: ExtensionToWebview) => (sent.push(message), true),
    onDidReceiveMessage: received.event,
  };
  const host: EditorHost = {
    extensionUri: vscode.Uri.file(directory),
    webviewReady: new vscode.EventEmitter(),
    rendered: new vscode.EventEmitter(),
  };
  new WorkflowsEditorProvider(host, async () => undefined, async () => []).resolveCustomTextEditor(document, {
    webview,
    onDidDispose: disposed.event,
    onDidChangeViewState: new vscode.EventEmitter().event,
  } as unknown as vscode.WebviewPanel);
  assert.match(webview.html, new RegExp(`data-view-type="${WORKFLOWS_VIEW_TYPE}"`));

  const statuses = () => {
    const last = sent.filter((message) => message.type === "definitions").at(-1);
    return last?.statuses;
  };
  try {
    received.fire({ type: "ready" });
    await waitFor(() => statuses() !== undefined, "the availability of definitions");
    assert.deepEqual(
      sent.map((message) => message.type),
      ["init", "workflowsModel", "definitions"],
    );
    assert.equal(statuses()!.ticket_workflow, "profile");
    assert.equal(statuses()!.address_workflow, "missing");

    const added = join(dirname(uri.fsPath), "workflows", "address_workflow", "definition.xml");
    await write(added, await readFile(local.fsPath, "utf8"));
    await waitFor(() => statuses()!.address_workflow === "profile", "the created definition");
    await rm(added);
    await waitFor(() => statuses()!.address_workflow === "missing", "the deleted definition");
    console.log("ok - the availability of definitions follows the files of the profile");

    // A creation requested by the webview: only the inputs are simulated.
    const { input, pick } = vscodePrompts;
    vscodePrompts.input = async () => "depuis_la_vue";
    vscodePrompts.pick = async (_title, choices) => choices[0]!.value;
    const start = sent.length;
    try {
      received.fire({ type: "workflowsOp", request: { type: "createWorkflow" } });
      await waitFor(() => sent.slice(start).some(({ type }) => type === "showWorkflow"), "the block to show");
      await waitFor(() => statuses()!.depuis_la_vue === "profile", "the definition of the new workflow");
    } finally {
      Object.assign(vscodePrompts, { input, pick });
    }
    const after = sent.slice(start).filter(({ type }) => type !== "definitions");
    // The view containing the new block precedes the request to show it.
    const shown = after.findIndex(({ type }) => type === "showWorkflow");
    const model = after.slice(0, shown).filter((message) => message.type === "workflowsModel").at(-1);
    assert.ok(model?.view.declared.includes("depuis_la_vue"));
    assert.deepEqual(after[shown], { type: "showWorkflow", workflowId: "depuis_la_vue" });
    console.log("ok - after a creation, the webview receives the view then the block to show");

    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await waitFor(() => sent.at(-1)?.type === "parseError", "the read error");
    const from = sent.length;
    // A webview recreated on invalid XML receives the last valid table.
    received.fire({ type: "ready" });
    await waitFor(() => sent.slice(from).some((message) => message.type === "definitions"), "the definitions");
    const types = sent.slice(from).map((message) => message.type);
    assert.deepEqual(types.filter((kind) => kind !== "definitions"), ["init", "workflowsModel", "parseError"]);
    console.log("ok - the webview recreated on invalid XML keeps the last view");
  } finally {
    disposed.fire();
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}

/** The declaration and the folder, once no type uses the workflow. */
async function checkDeletion(directory: string): Promise<void> {
  const { uri, file, local, original, document, elsewhere } = await profile(directory, "suppression");
  const folder = dirname(local.fsPath);
  const other = await elsewhere("testing", "ticket_workflow");
  const layout = join(folder, "definition.layout.json");
  const script = join(folder, "scripts", "notify.py");
  await write(layout, "{}");
  await write(script, "# notify");

  const forgotten: string[] = [];
  const context = contextFor(uri);
  const request = { type: "deleteWorkflow", workflowId: "ticket_workflow" } as const;
  const run = async (answers: (boolean | undefined)[], change: Partial<WorkflowsContext> = {}) => {
    const run = context(...answers);
    await runWorkflowsOperation(document, request, {
      ...run.context,
      forgetDefinition: async (definition) => void forgotten.push(definition.toString()),
      ...change,
    });
    return run;
  };
  /** Nothing has changed, neither in the XML nor on disk. */
  const untouched = async (text: string) => {
    assert.equal(document.getText(), text);
    assert.ok((await present(local.fsPath)) && (await present(script)) && (await present(layout)));
    assert.deepEqual(forgotten, []);
  };

  const used = await run([]);
  assert.deepEqual(used.asked, []);
  assert.match(used.errors[0]!, /still used by type Ticket/);
  await untouched(original);

  await runWorkflowsOperation(document, assign("Ticket", "ticket_workflow", null), context().context);
  const unused = document.getText();

  const cancelled = await run([false]);
  assert.match(cancelled.asked[0]!, /Delete workflow “ticket_workflow”\?/);
  assert.match(
    cancelled.asked[0]!,
    /workflows\/ticket_workflow\/ is permanently deleted, with 3 files:\ndefinition\.layout\.json\ndefinition\.xml\nscripts\/notify\.py\n/,
  );
  assert.deepEqual(cancelled.errors, []);
  await untouched(unused);

  const definition = await vscode.workspace.openTextDocument(local);
  const dirty = new vscode.WorkspaceEdit();
  dirty.insert(local, new vscode.Position(1, 0), "<!-- unsaved -->");
  assert.ok(await vscode.workspace.applyEdit(dirty));
  const unsaved = await run([]);
  assert.deepEqual(unsaved.asked, []);
  assert.match(unsaved.errors[0]!, /unsaved changes/);
  await untouched(unused);
  await vscode.window.showTextDocument(definition);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

  // A file appears while the confirmation is open.
  const late = join(folder, "late.txt");
  const racing = context(true);
  const confirm = racing.context.prompts.confirm;
  racing.context.prompts.confirm = async (...question) => {
    await write(late, "late");
    return confirm(...question);
  };
  await runWorkflowsOperation(document, request, racing.context);
  assert.match(racing.errors[0]!, /changed during the confirmation/);
  await untouched(unused);
  assert.ok(await present(late));
  await rm(late);

  const failing = await run([true], {
    apply: async () => {
      throw new Error("refused");
    },
  });
  assert.match(failing.errors[0]!, /refused/);
  await untouched(unused);
  console.log("ok - a workflow in use, an unsaved file, a change or a failure keeps every file");

  await vscode.commands.executeCommand("vscode.openWith", local, "default", { preview: false });
  const opened = () =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .some(({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === local.toString());
  assert.ok(opened());
  const done = await run([true]);
  assert.deepEqual(done.errors, []);
  assert.equal(await present(folder), false);
  assert.ok(await present(other.fsPath), "the definition of another profile stays");
  assert.equal(document.getText(), planned(unused, request));
  assert.ok(document.isDirty);
  assert.equal(await bytes(file), original);
  assert.deepEqual(forgotten, [local.toString()]);
  await waitFor(() => !opened(), "the closed tab of the deleted definition");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), unused);
  assert.equal(await present(folder), false);
  console.log("ok - a deletion removes the declaration and the folder; undo restores only the declaration");

  // Without any definition next to workflows.xml: only the declaration.
  const bare = await run([true]);
  assert.match(bare.asked[0]!, /No file is deleted: there is no definition\.xml/);
  assert.deepEqual(bare.errors, []);
  assert.equal(document.getText(), planned(unused, request));
  assert.ok(await present(other.fsPath));
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");

  const shared = await profile(directory, "dossier-partage", (text) =>
    text.replace(
      '<object name="ticket_workflow"',
      '<object name="My Workflow" meta_type="Workflow"/>\n <object name="My_Workflow" meta_type="Workflow"/>\n <object name="ticket_workflow"',
    ),
  );
  const common = await write(
    join(dirname(shared.file), "workflows", "My_Workflow", "definition.xml"),
    await readFile(shared.local.fsPath, "utf8"),
  );
  const keeping = contextFor(shared.uri)(true);
  await runWorkflowsOperation(shared.document, { type: "deleteWorkflow", workflowId: "My Workflow" }, keeping.context);
  assert.match(keeping.asked[0]!, /also the one of “My_Workflow”/);
  assert.deepEqual(keeping.errors, []);
  assert.ok(await present(common.fsPath));
  assert.doesNotMatch(shared.document.getText(), /"My Workflow"/);
  await vscode.window.showTextDocument(shared.document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("ok - without its own folder, only the declaration is deleted");
}

/** VS Code may keep a deleted document open for minutes: its problems must not stay. */
async function checkForgottenProblems(directory: string): Promise<void> {
  const { local } = await profile(directory, "problemes-oublies");
  const valid = await readFile(local.fsPath, "utf8");
  await writeFile(local.fsPath, valid.replace(/new_state="[^"]+"/, 'new_state="nowhere"'));
  await vscode.workspace.openTextDocument(local);
  const count = () => vscode.languages.getDiagnostics(local).length;
  await waitFor(() => count() > 0, "the problems of the definition");
  const ofExtension = count();

  // A second registration, next to the one of the activated extension: it adds as many problems.
  const translations = new TranslationStore(memento());
  const diagnostics = registerDiagnostics(translations);
  try {
    await waitFor(() => count() === 2 * ofExtension, "the problems of the second registration");
    diagnostics.forget(local);
    await waitFor(() => count() === ofExtension, "the forgotten problems");
    console.log("ok - a deleted definition leaves no problem, even while its document is open");
  } finally {
    diagnostics.dispose();
    translations.dispose();
  }
}

/** From a definition: the `workflows.xml` to open. */
async function checkWorkflowsLocator(directory: string): Promise<void> {
  const { root, uri, local, elsewhere } = await profile(directory, "retour");
  const orphan = await elsewhere("surcharge", "ticket_workflow");
  const never = async (): Promise<vscode.Uri[]> => assert.fail("the search is useless");
  const same = await findWorkflowsXml(local, scripted().context.prompts, never);
  assert.equal(same?.toString(), uri.toString());

  const single = await findWorkflowsXml(orphan, scripted().context.prompts, async () => [uri]);
  assert.equal(single?.toString(), uri.toString());

  const second = await write(join(root, "profiles", "testing", "workflows.xml"), "<object/>");
  const choice = scripted(vscode.workspace.asRelativePath(second));
  const chosen = await findWorkflowsXml(orphan, choice.context.prompts, async () => [second, uri]);
  assert.equal(choice.asked.length, 1);
  assert.equal(chosen?.toString(), second.toString());

  const missing = scripted();
  assert.equal(await findWorkflowsXml(orphan, missing.context.prompts, async () => []), undefined);
  assert.match(missing.notices[0]!, /No workflows\.xml found/);
  console.log("ok - a definition finds workflows.xml in its profile, otherwise in the open folder");
}

/** The block to show, whether the editor is closed, ready or hidden. */
async function checkShow(directory: string): Promise<void> {
  const { uri, document } = await profile(directory, "montrer");
  const sent: ExtensionToWebview[] = [];
  const received = new vscode.EventEmitter<WebviewToExtension>();
  const disposed = new vscode.EventEmitter<void>();
  const viewState = new vscode.EventEmitter<void>();
  const webview = {
    options: {},
    html: "",
    cspSource: "test:",
    asWebviewUri: (target: vscode.Uri) => target,
    postMessage: async (message: ExtensionToWebview) => (sent.push(message), true),
    onDidReceiveMessage: received.event,
  };
  const panel = { webview, visible: true, onDidDispose: disposed.event, onDidChangeViewState: viewState.event };
  const host: EditorHost = {
    extensionUri: vscode.Uri.file(directory),
    webviewReady: new vscode.EventEmitter(),
    rendered: new vscode.EventEmitter(),
  };
  const provider = new WorkflowsEditorProvider(host, async () => undefined, async () => []);
  const shown = () => sent.filter((message) => message.type === "showWorkflow");
  const ready = async () => {
    const from = sent.length;
    received.fire({ type: "ready" });
    await waitFor(() => sent.slice(from).some(({ type }) => type === "definitions"), "the ready webview");
    return sent.slice(from).map(({ type }) => type);
  };
  const { info } = vscodePrompts;
  const notices: string[] = [];
  vscodePrompts.info = (message) => void notices.push(message);
  try {
    // Editor not open yet: the request waits for the first view.
    await provider.show(uri, "ticket_workflow");
    provider.resolveCustomTextEditor(document, panel as unknown as vscode.WebviewPanel);
    assert.equal(shown().length, 0);
    const first = await ready();
    await waitFor(() => shown().length === 1, "the block requested before opening");
    assert.ok(first.indexOf("workflowsModel") < first.indexOf("showWorkflow"));
    assert.deepEqual(shown()[0], { type: "showWorkflow", workflowId: "ticket_workflow" });

    await provider.show(uri, "address_workflow");
    assert.deepEqual(shown().at(-1), { type: "showWorkflow", workflowId: "address_workflow" });
    assert.equal(shown().length, 2);

    // Hidden, the webview would receive nothing: the request waits for it to be recreated.
    panel.visible = false;
    viewState.fire();
    await provider.show(uri, "ticket_workflow");
    assert.equal(shown().length, 2);
    panel.visible = true;
    viewState.fire();
    await ready();
    await waitFor(() => shown().length === 3, "the block requested while hidden");
    await ready();
    assert.equal(shown().length, 3);

    assert.deepEqual(notices, []);
    await provider.show(uri, "workflow_absent");
    assert.equal(shown().length, 3);
    assert.deepEqual(notices, ["“workflow_absent” is not referenced anywhere in workflows.xml."]);
    console.log("ok - the workflow block is shown to a closed, ready or hidden editor");
  } finally {
    vscodePrompts.info = info;
    disposed.fire();
    // `show` opened the file in the real editor.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
}
