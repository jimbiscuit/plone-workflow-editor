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
import type { ExtensionApi } from "../../src/extension/extension";
import type { EditorHost, RenderedEvent } from "../../src/extension/webviewHtml";
import { WorkflowsEditorProvider } from "../../src/extension/workflowsEditor";
import { scripted } from "./operations";

/** Compilé dans dist/test/. */
const FIXTURES = resolve(__dirname, "..", "..", "test/fixtures/real");
const BOM = "\uFEFF";
const OTHER = "$(edit) Autre identifiant…";
const NONE = "$(circle-slash) Sans workflow";
const SKELETON = "$(file) Squelette vide";

const assign = (key: string, from: string | null, to: string | null) =>
  ({ type: "assignType", key, from, to }) as const;

/** Le texte que donne le cœur pour une suite d'opérations, sans mémoire des formes. */
const planned = (text: string, ...operations: WorkflowsOperation[]) =>
  operations.reduce((current, operation) => {
    const parsed = parseXml(current);
    return applyEdits(current, planWorkflowsOperation(parsed, buildWorkflowTool(parsed), operation).edits);
  }, text);

/** Les lignes retirées et ajoutées entre deux textes, comme les montrerait `git diff`. */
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

/** Un profil : le vrai `workflows.xml`, avec la définition de `ticket_workflow` à côté. */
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
  await checkLocator(directory);
  await checkSession(directory);
  await checkWorkflowsLocator(directory);
  await checkShow(directory);
}

/** Un contexte à réponses préparées ; la mémoire des formes dure comme celle d'un éditeur. */
function contextFor(uri: vscode.Uri) {
  const shapes = new Map<string, string>();
  return (...answers: (string | boolean | undefined)[]) => {
    const script = scripted(...answers);
    const context: WorkflowsContext = {
      ...script.context,
      shapes,
      definitions: () => findDefinitions(uri, async () => []),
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
    await waitFor(() => renders.length > 0, "la vue");
    assert.deepEqual([renders[0]!.nodes, renders[0]!.edges], [32, 32]);
    console.log("ok - la vue de workflows.xml reçoit les 32 types et leur workflow");

    const script = contextFor(uri)();
    await runWorkflowsOperation(document, assign("Ticket", "ticket_workflow", null), script.context);
    assert.deepEqual(script.errors, []);
    const expected = planned(original, assign("Ticket", "ticket_workflow", null));
    assert.equal(document.getText(), expected);
    assert.ok(document.isDirty);
    assert.equal(await readFile(file, "utf8"), original, "le fichier ne doit pas être sauvegardé");
    await waitFor(() => renders.at(-1)!.edges === 31, "la nouvelle vue");

    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), original, "une seule annulation doit tout restaurer");
    await vscode.commands.executeCommand("redo");
    assert.equal(document.getText(), expected);
    await vscode.commands.executeCommand("undo");
    console.log("ok - workflows.xml : un déplacement, une annulation, aucune sauvegarde");
  } finally {
    subscription.dispose();
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}

/** Ce que verrait `git diff` : les octets du fichier sauvegardé. */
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

    // `RoadDecree` s'écrit `/>` quand la plupart des autres ont ` />`.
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
    assert.equal(await bytes(file), original, `${name} : un aller-retour ne doit laisser aucun diff`);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  }
  console.log("ok - fichier sauvegardé : une ligne par déplacement, aucun diff après un aller-retour (LF, CRLF + BOM)");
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
  // Les workflows cités et ceux du profil sont proposés, pas celui d'aujourd'hui.
  assert.match(first.asked[0]!, /activation_workflow/);
  assert.doesNotMatch(first.asked[0]!, /[[ ]ticket_workflow[,\]]/);
  assert.equal(document.getText(), planned(original, assign("Ticket", "ticket_workflow", "cu2_workflow")));
  const second = await run({ type: "moveType", key: "Ticket", from: "cu2_workflow" }, NONE);
  assert.deepEqual(second.errors, []);
  await run({ type: "moveType", key: "Ticket", from: null }, "ticket_workflow");
  assert.equal(document.getText(), original);

  // La même demande une seconde fois : le XML a changé, rien ne bouge.
  await run(assign("Ticket", "ticket_workflow", "cu2_workflow"));
  const moved = document.getText();
  const stale = await run(assign("Ticket", "ticket_workflow", null));
  assert.match(stale.errors[0]!, /n'existe plus/);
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
  assert.match(removal.asked[0]!, /Supprimer le type « News Item »[\s\S]*Aucun workflow lié\./);
  await step(
    { type: "addType", workflowId: "cu2_workflow" },
    { type: "addType", typeId: "N", workflowId: "cu2_workflow" },
    "N",
  );
  await step({ type: "removeType", key: "N" }, { type: "removeType", key: "N" }, true);
  assert.equal(expected, original);
  console.log("ok - déplacer, ajouter, supprimer : chaque demande ne change que les lignes visées");

  // Le XML change pendant la confirmation.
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
  assert.match(script.errors[0]!, /a changé pendant la confirmation/);
  assert.ok(document.getText().includes('type_id="Ticket"'));

  const invalid = new vscode.WorkspaceEdit();
  invalid.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
  assert.ok(await vscode.workspace.applyEdit(invalid));
  const broken = document.getText();
  for (const request of [{ type: "addType" }, { type: "createWorkflow" }] as const) {
    const failing = await run(request);
    assert.match(failing.errors[0]!, /^XML invalide ligne \d+ : corrigez-le avant de modifier les workflows\./);
  }
  assert.equal(document.getText(), broken);
  console.log("ok - workflows.xml : refus si le XML a changé ou n'est pas valide");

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

  // La saisie refuse un identifiant déclaré, un dossier occupé et un chemin.
  const refusals = context();
  refusals.context.prompts.input = async (_title, _value, validate) => {
    assert.match(validate("cu2_workflow")!, /déjà déclaré/);
    assert.match(validate("..")!, /Identifiant/);
    assert.match(validate("a/b")!, /Identifiant/);
    assert.equal(validate("nouveau_workflow"), undefined);
    return undefined;
  };
  await runWorkflowsOperation(document, { type: "createWorkflow" }, refusals.context);

  const skeleton = await create("nouveau_workflow", SKELETON);
  assert.deepEqual([skeleton.errors, skeleton.outcome], [[], { created: "nouveau_workflow" }]);
  assert.match(skeleton.asked[1]!, /Squelette vide, \$\(copy\) Copie de ticket_workflow/);
  assert.equal(await bytes(definition("nouveau_workflow")), skeletonDefinition("nouveau_workflow", "\n"));
  const declared = planned(original, { type: "declareWorkflow", workflowId: "nouveau_workflow" });
  assert.equal(document.getText(), declared);
  assert.ok(document.isDirty);
  assert.equal(await bytes(file), original, "workflows.xml ne doit pas être sauvegardé");
  assert.ok(await document.save());
  assert.deepEqual(lineDiff(original, await bytes(file)), {
    removed: [],
    added: [' <object name="nouveau_workflow" meta_type="Workflow"/>'],
  });
  console.log("ok - créer un workflow : le fichier est écrit, et une seule ligne s'ajoute à workflows.xml");

  await openWorkflow(
    await findDefinitions(uri, async () => []),
    "nouveau_workflow",
    scripted().context.prompts,
  );
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  assert.ok(input instanceof vscode.TabInputCustom && input.viewType === DEFINITION_VIEW_TYPE);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");

  // Une copie, d'un dossier qui contient aussi des scripts.
  await mkdir(join(workflows, "ticket_workflow", "scripts"));
  const source = await bytes(local.fsPath);
  const copied = await create("copie_workflow", "$(copy) Copie de ticket_workflow");
  assert.deepEqual(copied.errors, []);
  assert.equal(await bytes(definition("copie_workflow")), copyDefinition(source, "copie_workflow"));
  assert.match(copied.notices[0]!, /Seul definition\.xml a été copié.*scripts/);
  assert.deepEqual(await readdir(join(workflows, "copie_workflow")), ["definition.xml"]);
  assert.equal(await bytes(local.fsPath), source, "la source ne doit pas changer");

  // Une source ouverte et modifiée est copiée telle que l'éditeur la montre.
  const opened = await vscode.workspace.openTextDocument(local);
  const change = new vscode.WorkspaceEdit();
  change.insert(local, new vscode.Position(1, 0), "<!-- pas encore sauvegardé -->\n");
  assert.ok(await vscode.workspace.applyEdit(change));
  await create("brouillon_workflow", "$(copy) Copie de ticket_workflow");
  assert.equal(await bytes(definition("brouillon_workflow")), copyDefinition(opened.getText(), "brouillon_workflow"));
  await vscode.window.showTextDocument(opened);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("ok - copier un workflow : seule la racine change, et les fichiers non copiés sont signalés");

  // Rien n'est écrasé, même si le fichier apparaît pendant les saisies.
  const before = document.getText();
  const race = context("course_workflow");
  race.context.prompts.pick = async (_title, choices) => {
    await write(definition("course_workflow"), "à garder");
    return choices[0]!.value;
  };
  await runWorkflowsOperation(document, { type: "createWorkflow" }, race.context);
  assert.match(race.errors[0]!, /existe déjà : rien n'est écrasé/);
  assert.equal(await bytes(definition("course_workflow")), "à garder");
  assert.equal(document.getText(), before);

  // La déclaration échoue : ce qui vient d'être créé disparaît.
  const failing = context("echec_workflow", SKELETON);
  failing.context.apply = async () => {
    throw new Error("écriture refusée");
  };
  assert.deepEqual(await runWorkflowsOperation(document, { type: "createWorkflow" }, failing.context), {});
  assert.match(failing.errors[0]!, /écriture refusée/);
  assert.equal(await present(join(workflows, "echec_workflow")), false);
  assert.ok(await present(definition("ticket_workflow")));

  // Une source illisible : aucun fichier.
  await write(definition("casse_workflow"), "<dc-workflow>");
  const broken = await create("depuis_casse", "$(copy) Copie de casse_workflow");
  assert.match(broken.errors[0]!, /casse_workflow\/definition\.xml n'est pas un workflow lisible \(ligne 1\)/);
  assert.equal(await present(join(workflows, "depuis_casse")), false);
  assert.equal(document.getText(), before);
  console.log("ok - création refusée ou en échec : rien n'est écrasé et rien ne reste");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function checkLocator(directory: string): Promise<void> {
  const { uri, local, elsewhere } = await profile(directory, "localisation");
  const copy = await elsewhere("autre", "ticket_workflow");
  const first = await elsewhere("autre", "address_workflow");
  const second = await elsewhere("testing", "address_workflow");
  // Sans dossier ouvert, la recherche de VS Code ne trouverait rien : elle est simulée.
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
  // Le fichier du même profil prime, sans rien demander.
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
  assert.match(missing.notices[0]!, /Aucun definition\.xml trouvé pour « activation_workflow »/);
  assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, undefined);
  console.log("ok - un workflow s'ouvre depuis son profil, sinon depuis le dossier ouvert");
}

/** Les messages envoyés à la webview, et la surveillance des définitions. */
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
  new WorkflowsEditorProvider(host, async () => []).resolveCustomTextEditor(document, {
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
    await waitFor(() => statuses() !== undefined, "la disponibilité des définitions");
    assert.deepEqual(
      sent.map((message) => message.type),
      ["init", "workflowsModel", "definitions"],
    );
    assert.equal(statuses()!.ticket_workflow, "profile");
    assert.equal(statuses()!.address_workflow, "missing");

    const added = join(dirname(uri.fsPath), "workflows", "address_workflow", "definition.xml");
    await write(added, await readFile(local.fsPath, "utf8"));
    await waitFor(() => statuses()!.address_workflow === "profile", "la définition créée");
    await rm(added);
    await waitFor(() => statuses()!.address_workflow === "missing", "la définition supprimée");
    console.log("ok - la disponibilité des définitions suit les fichiers du profil");

    // Une création demandée par la webview : seules les saisies sont simulées.
    const { input, pick } = vscodePrompts;
    vscodePrompts.input = async () => "depuis_la_vue";
    vscodePrompts.pick = async (_title, choices) => choices[0]!.value;
    const start = sent.length;
    try {
      received.fire({ type: "workflowsOp", request: { type: "createWorkflow" } });
      await waitFor(() => sent.slice(start).some(({ type }) => type === "showWorkflow"), "le bloc à montrer");
      await waitFor(() => statuses()!.depuis_la_vue === "profile", "la définition du nouveau workflow");
    } finally {
      Object.assign(vscodePrompts, { input, pick });
    }
    const after = sent.slice(start).filter(({ type }) => type !== "definitions");
    // La vue qui contient le nouveau bloc précède la demande de le montrer.
    const shown = after.findIndex(({ type }) => type === "showWorkflow");
    const model = after.slice(0, shown).filter((message) => message.type === "workflowsModel").at(-1);
    assert.ok(model?.view.declared.includes("depuis_la_vue"));
    assert.deepEqual(after[shown], { type: "showWorkflow", workflowId: "depuis_la_vue" });
    console.log("ok - après une création, la webview reçoit la vue puis le bloc à montrer");

    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), "<cassé>");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await waitFor(() => sent.at(-1)?.type === "parseError", "l'erreur de lecture");
    const from = sent.length;
    // Une webview recréée sur un XML invalide reçoit le dernier tableau valide.
    received.fire({ type: "ready" });
    await waitFor(() => sent.slice(from).some((message) => message.type === "definitions"), "les définitions");
    const types = sent.slice(from).map((message) => message.type);
    assert.deepEqual(types.filter((kind) => kind !== "definitions"), ["init", "workflowsModel", "parseError"]);
    console.log("ok - la webview recréée sur un XML invalide garde la dernière vue");
  } finally {
    disposed.fire();
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}

/** Depuis une définition : le `workflows.xml` à ouvrir. */
async function checkWorkflowsLocator(directory: string): Promise<void> {
  const { root, uri, local, elsewhere } = await profile(directory, "retour");
  const orphan = await elsewhere("surcharge", "ticket_workflow");
  const never = async (): Promise<vscode.Uri[]> => assert.fail("la recherche est inutile");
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
  assert.match(missing.notices[0]!, /Aucun workflows\.xml trouvé/);
  console.log("ok - une définition retrouve workflows.xml dans son profil, sinon dans le dossier ouvert");
}

/** Le bloc à montrer, que l'éditeur soit fermé, prêt ou masqué. */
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
  const provider = new WorkflowsEditorProvider(host, async () => []);
  const shown = () => sent.filter((message) => message.type === "showWorkflow");
  const ready = async () => {
    const from = sent.length;
    received.fire({ type: "ready" });
    await waitFor(() => sent.slice(from).some(({ type }) => type === "definitions"), "la webview prête");
    return sent.slice(from).map(({ type }) => type);
  };
  const { info } = vscodePrompts;
  const notices: string[] = [];
  vscodePrompts.info = (message) => void notices.push(message);
  try {
    // Éditeur pas encore ouvert : la demande attend la première vue.
    await provider.show(uri, "ticket_workflow");
    provider.resolveCustomTextEditor(document, panel as unknown as vscode.WebviewPanel);
    assert.equal(shown().length, 0);
    const first = await ready();
    await waitFor(() => shown().length === 1, "le bloc demandé avant l'ouverture");
    assert.ok(first.indexOf("workflowsModel") < first.indexOf("showWorkflow"));
    assert.deepEqual(shown()[0], { type: "showWorkflow", workflowId: "ticket_workflow" });

    await provider.show(uri, "address_workflow");
    assert.deepEqual(shown().at(-1), { type: "showWorkflow", workflowId: "address_workflow" });
    assert.equal(shown().length, 2);

    // Masquée, la webview ne recevrait rien : la demande attend qu'elle soit recréée.
    panel.visible = false;
    viewState.fire();
    await provider.show(uri, "ticket_workflow");
    assert.equal(shown().length, 2);
    panel.visible = true;
    viewState.fire();
    await ready();
    await waitFor(() => shown().length === 3, "le bloc demandé pendant le masquage");
    await ready();
    assert.equal(shown().length, 3);

    assert.deepEqual(notices, []);
    await provider.show(uri, "workflow_absent");
    assert.equal(shown().length, 3);
    assert.deepEqual(notices, ["« workflow_absent » n'est cité nulle part dans workflows.xml."]);
    console.log("ok - le bloc du workflow est montré à un éditeur fermé, prêt ou masqué");
  } finally {
    vscodePrompts.info = info;
    disposed.fire();
    // `show` a ouvert le fichier dans le vrai éditeur.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
}
