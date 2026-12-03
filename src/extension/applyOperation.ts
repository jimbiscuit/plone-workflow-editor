import * as vscode from "vscode";
import { idError, type IdKind, impact, type Operation, OperationError, planOperation } from "../core/edit/operations";
import { hasRemovableMaps, permissionError, statesLacking } from "../core/edit/permissions";
import type { TextEdit } from "../core/edit/primitives";
import { bendKey, type Positions } from "../core/layout/positions";
import { buildWorkflow, type Transition, type Workflow } from "../core/model/dcworkflow";
import type { OperationRequest } from "../core/protocol";
import { type EntityRef, findState, findTransition, findVariable, transitionKeys } from "../core/view/workflowView";
import { hasMixedLineEndings } from "../core/xml/entities";
import { XmlError } from "../core/xml/errors";
import { parseXml } from "../core/xml/tree";

export interface Choice<T> {
  label: string;
  description?: string;
  value: T;
}

/** The exchanges with the user, replaced in integration tests. */
export interface Prompts {
  /** `undefined` if the input is abandoned. */
  input(title: string, value: string, validate: (value: string) => string | undefined): Thenable<string | undefined>;
  pick<T>(title: string, choices: Choice<T>[]): Thenable<T | undefined>;
  /** Modal window; true if the user chooses `action`. */
  confirm(message: string, detail: string, action: string): Thenable<boolean>;
  /** Modal window with several actions; `undefined` if the user cancels. */
  choose<T extends string>(message: string, detail: string, actions: T[]): Thenable<T | undefined>;
  info(message: string): void;
  error(message: string): void;
}

export const vscodePrompts: Prompts = {
  input: (title, value, validateInput) =>
    vscode.window.showInputBox({ title, value, validateInput, ignoreFocusOut: true }),
  pick: async (title, choices) =>
    (await vscode.window.showQuickPick(choices, { title, matchOnDescription: true }))?.value,
  confirm: async (message, detail, action) =>
    (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action,
  choose: <T extends string>(message: string, detail: string, actions: T[]) =>
    vscode.window.showWarningMessage<T>(message, { modal: true, detail }, ...actions),
  info: (message) => void vscode.window.showInformationMessage(message),
  error: (message) => void vscode.window.showErrorMessage(message),
};

/** What an edit changes for the display. */
export interface Outcome {
  /** Positions to copy: new key → old one, for nodes and arrow offsets. */
  copies: Record<string, string>;
  /** Positions of the created nodes. */
  positions: Positions;
  /** Entity to select. */
  select?: EntityRef;
  /** Variable whose block is to be opened; absent except on creation. */
  showVariable?: string;
}

/** What is needed to write into a document, whatever the editor. */
export interface EditContext {
  prompts: Prompts;
  /** Documents (URI) whose line ending risk has been accepted. */
  acceptedLineEndings: Set<string>;
}

export interface OperationContext extends EditContext {
  /** Called just before writing: the message it sends precedes the new model. */
  beforeApply?: (outcome: Outcome) => Thenable<unknown>;
}

/**
 * Runs a requested edit: inputs and confirmations, then a single `WorkspaceEdit`
 * computed on the current text. Never saves.
 * Returns `undefined` if nothing could or had to be done.
 */
export async function runOperation(
  document: vscode.TextDocument,
  request: OperationRequest,
  context: OperationContext,
): Promise<Outcome | undefined> {
  const { prompts } = context;
  try {
    const model = read(document);
    if (!(await acceptLineEndings(document, context))) {
      return undefined;
    }
    const operation = await complete(model, request, prompts);
    if (!operation) {
      return undefined;
    }

    // The XML may have changed during the inputs: everything is recomputed on the current text.
    const parsed = parseXml(document.getText());
    const workflow = buildWorkflow(parsed);
    if (impact(workflow, operation) !== impact(model, operation)) {
      throw new OperationError("The XML changed during the confirmation. Try again.");
    }
    const plan = planOperation(parsed, workflow, operation);
    const position = "position" in request ? request.position : undefined;
    const created = operation.type === "createState" || operation.type === "duplicateState";
    const outcome: Outcome = {
      copies: { ...plan.nodeKeys, ...bendCopies(plan.edgeKeys ?? {}) },
      positions: created && position ? { [operation.id]: position } : {},
      select: plan.select,
      ...(plan.showVariable === undefined ? {} : { showVariable: plan.showVariable }),
    };
    if (plan.edits.length > 0) {
      await context.beforeApply?.(outcome);
      await applyToDocument(document, plan.edits);
    }
    if (plan.notice) {
      prompts.info(plan.notice);
    }
    return outcome;
  } catch (error) {
    reportFailure(error, prompts, "the graph");
    return undefined;
  }
}

/** Why an edit did not happen. `surface`: what the editor shows. */
export function reportFailure(error: unknown, prompts: Prompts, surface: string): void {
  if (error instanceof XmlError) {
    prompts.error(`Invalid XML at line ${error.line}: fix it before editing ${surface}. ${error.message}`);
    return;
  }
  // Refusals from the primitives (comment that would be lost…) have a readable message.
  if (!(error instanceof OperationError)) {
    console.error(error);
  }
  prompts.error(`Cannot apply the change: ${error instanceof Error ? error.message : String(error)}`);
}

const bendCopies = (edgeKeys: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(edgeKeys).map(([key, from]) => [bendKey(key), bendKey(from)]));

const read = (document: vscode.TextDocument): Workflow => buildWorkflow(parseXml(document.getText()));

/** A single `WorkspaceEdit`: an action is undone in one go. */
export async function applyToDocument(document: vscode.TextDocument, edits: TextEdit[]): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  for (const { start, end, newText } of edits) {
    edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), newText);
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new OperationError("VS Code refused the change (read-only file?).");
  }
}

/**
 * VS Code makes mixed line endings uniform as soon as the file is opened: any
 * save would then change other lines. We compare with the file on disk and warn
 * before the first edit.
 */
export async function acceptLineEndings(document: vscode.TextDocument, context: EditContext): Promise<boolean> {
  const id = document.uri.toString();
  if (context.acceptedLineEndings.has(id)) {
    return true;
  }
  let text: string;
  try {
    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(document.uri));
  } catch {
    // Document without a file to re-read: nothing to compare.
    return true;
  }
  if (!hasMixedLineEndings(text)) {
    return true;
  }
  const accepted = await context.prompts.confirm(
    "This file mixes several kinds of line endings.",
    "VS Code makes them uniform: when saving, lines you did not edit will change too.",
    "Edit anyway",
  );
  if (accepted) {
    context.acceptedLineEndings.add(id);
  }
  return accepted;
}

const gone = (): never => {
  throw new OperationError("This element no longer exists in the XML.");
};

/** Asks for what the request is missing. `undefined`: the user gives up. */
async function complete(
  workflow: Workflow,
  request: OperationRequest,
  prompts: Prompts,
): Promise<Operation | undefined> {
  const askId = (kind: IdKind, title: string, value: string, currentId?: string) =>
    prompts.input(title, value, (id) => idError(workflow, kind, id, currentId));

  switch (request.type) {
    case "createState": {
      const id = await askId("state", "Id of the new state", "");
      return id === undefined ? undefined : { type: "createState", id };
    }
    case "duplicateState": {
      const state = findState(workflow, request.key) ?? gone();
      const id = await askId("state", `Duplicate state “${state.id}”: new id`, `${state.id}_copy`);
      return id === undefined ? undefined : { type: "duplicateState", key: request.key, id };
    }
    case "renameState": {
      const state = findState(workflow, request.key) ?? gone();
      const id = await askId("state", `Rename state “${state.id}”`, state.id, state.id);
      return id === undefined ? undefined : { type: "renameState", key: request.key, id };
    }
    case "renameTransition": {
      const transition = findTransition(workflow, request.key) ?? gone();
      const id = await askId("transition", `Rename transition “${transition.id}”`, transition.id, transition.id);
      return id === undefined ? undefined : { type: "renameTransition", key: request.key, id };
    }
    case "deleteState":
    case "deleteTransition": {
      const detail = impact(workflow, request);
      if (detail === null) {
        return request;
      }
      const find = request.type === "deleteState" ? findState : findTransition;
      const { id } = find(workflow, request.key) ?? gone();
      const what = request.type === "deleteState" ? "state" : "transition";
      return (await prompts.confirm(`Delete ${what} “${id}”?`, detail, "Delete")) ? request : undefined;
    }
    case "createVariable": {
      const id = await askId("variable", "Id of the new variable", "");
      return id === undefined ? undefined : { type: "createVariable", id };
    }
    case "deleteVariable": {
      const { id } = findVariable(workflow, request.key) ?? gone();
      const message = `Delete variable “${id}”?`;
      return (await prompts.confirm(message, impact(workflow, request)!, "Delete")) ? request : undefined;
    }
    case "connect":
      return connect(workflow, request.source, request.target, prompts);
    case "addPermission":
      return addPermission(workflow, prompts);
    case "removePermission":
      return removePermission(workflow, request.name, prompts);
    default:
      return request;
  }
}

/** The name, then the offer to create the matching maps. */
async function addPermission(workflow: Workflow, prompts: Prompts): Promise<Operation | undefined> {
  const name = (
    await prompts.input("New managed permission", "", (value) => permissionError(workflow, value))
  )?.trim();
  if (name === undefined) {
    return undefined;
  }
  const lacking = statesLacking(workflow, name).length;
  if (lacking === 0) {
    return { type: "addPermission", name, createMaps: false };
  }
  const create = "Create the maps";
  const choice = await prompts.choose(
    `Also create the permission-maps of “${name}”?`,
    `States without a permission-map for it: ${lacking}. The created maps (acquired="True", no role) do not change the behavior of the workflow.`,
    [create, "Permission only"],
  );
  return choice === undefined ? undefined : { type: "addPermission", name, createMaps: choice === create };
}

async function removePermission(workflow: Workflow, name: string, prompts: Prompts): Promise<Operation | undefined> {
  if (!workflow.permissions.some(({ value }) => value === name)) {
    return gone();
  }
  const operation = { type: "removePermission", name, removeMaps: false } as const;
  const detail = impact(workflow, operation)!;
  const message = `Delete permission “${name}”?`;
  if (!hasRemovableMaps(workflow, name)) {
    return (await prompts.confirm(message, detail, "Delete")) ? operation : undefined;
  }
  const withMaps = "Also delete the maps";
  const choice = await prompts.choose(message, detail, [withMaps, "Permission only"]);
  return choice === undefined ? undefined : { ...operation, removeMaps: choice === withMaps };
}

/** Reuse a transition leading to the target, or create one. */
async function connect(
  workflow: Workflow,
  source: string,
  target: string,
  prompts: Prompts,
): Promise<Operation | undefined> {
  const from = findState(workflow, source) ?? gone();
  const to = findState(workflow, target) ?? gone();
  if (workflow.states.find(({ id }) => id === to.id) !== to) {
    throw new OperationError(`“${to.id}” is duplicated: an arrow would lead to its first occurrence.`);
  }

  const keys = transitionKeys(workflow);
  // A transition without `new_state` stays in its state: it suits a loop.
  const leadsThere = ({ newState }: Transition) => newState === to.id || (newState === "" && from === to);
  const reusable = workflow.transitions
    .map((transition, index) => ({ transition, key: keys[index]! }))
    .filter(
      ({ transition }) =>
        leadsThere(transition) &&
        workflow.transitions.find(({ id }) => id === transition.id) === transition &&
        !from.exitTransitions.some(({ transitionId }) => transitionId === transition.id),
    );

  let transitionKey: string | null = null;
  if (reusable.length > 0) {
    const chosen = await prompts.pick<{ key: string | null }>(`Arrow from “${from.id}” to “${to.id}”`, [
      ...reusable.map(({ transition, key }) => ({
        label: transition.id,
        description: transition.title === transition.id ? "" : transition.title,
        value: { key },
      })),
      { label: "$(add) Create a transition…", value: { key: null } },
    ]);
    if (!chosen) {
      return undefined;
    }
    transitionKey = chosen.key;
  }
  if (transitionKey !== null) {
    return { type: "addExit", source, transitionKey };
  }
  const id = await prompts.input(`New transition from “${from.id}” to “${to.id}”`, "", (value) =>
    idError(workflow, "transition", value),
  );
  return id === undefined ? undefined : { type: "createTransition", source, target, id };
}
