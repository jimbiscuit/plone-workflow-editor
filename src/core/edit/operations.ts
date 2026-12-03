// Business operations of the editor. Each one is pure: it reads the current document
// and returns targeted edits, without ever re-serializing the XML.
//
// An operation designates an element by its key. References (`new_state`,
// `<exit-transition>`, `initial_state`) designate the first occurrence of an id,
// as in the view.

import { buildWorkflow, type Guard, type State, type Transition, type Variable, type Workflow } from "../model/dcworkflow";
import {
  type EntityRef,
  findTransition,
  findVariable,
  isDefaultEditable,
  listExits,
  stateKeys,
  transitionKeys,
} from "../view/workflowView";
import { attributeValue, type Element, parseXml, usualIndent, type XmlDocument } from "../xml/tree";
import {
  applyEdits,
  coalesce,
  diffEdit,
  type InsertPosition,
  insertChild,
  reindent,
  removeElement,
  setAttr,
  setText,
  type TextEdit,
} from "./primitives";
import {
  addPermission,
  type CellPatch,
  type CellRef,
  type CellValue,
  changePermissionMaps,
  removalImpact,
  removePermission,
  setPermissionMaps,
} from "./permissions";
import { STANDARD_VARIABLES } from "./newWorkflow";
import {
  elementXml,
  fail,
  gone,
  keepComments,
  list,
  OperationError,
  rootPosition,
  stateAt,
  write,
  writeFlag,
} from "./shared";

export { OperationError };

// In `changes`, only the fields present are written: a stale view cannot
// overwrite the others.

export interface GuardChanges {
  permissions?: string[];
  roles?: string[];
  groups?: string[];
  /** `""` removes `<guard-expression>`. */
  expression?: string;
}

export interface WorkflowChanges {
  workflowId?: string;
  title?: string;
  description?: string;
  stateVariable?: string;
  initialState?: string;
  managerBypass?: boolean;
}

export interface StateChanges {
  title?: string;
  description?: string;
}

export interface ActionChanges {
  text?: string;
  url?: string;
  category?: string;
  icon?: string;
}

export interface TransitionChanges {
  title?: string;
  description?: string;
  newState?: string;
  trigger?: string;
  beforeScript?: string;
  afterScript?: string;
  action?: ActionChanges;
  guard?: GuardChanges;
}

export interface DefaultValue {
  kind: "value" | "expression";
  text: string;
  /** `type` attribute of `<value>`. */
  type: string;
}

export interface VariableChanges {
  description?: string;
  forCatalog?: boolean;
  forStatus?: boolean;
  updateAlways?: boolean;
  /** `null` removes `<default>`. */
  default?: Partial<DefaultValue> | null;
  guard?: GuardChanges;
}

/** A complete operation: inputs and confirmations have already happened. */
export type Operation =
  | { type: "setWorkflow"; changes: WorkflowChanges }
  | { type: "setState"; key: string; changes: StateChanges }
  | { type: "setTransition"; key: string; changes: TransitionChanges }
  | { type: "setVariable"; key: string; changes: VariableChanges }
  | { type: "createVariable"; id: string }
  | { type: "deleteVariable"; key: string }
  | { type: "createState"; id: string }
  | { type: "duplicateState"; key: string; id: string }
  | { type: "renameState"; key: string; id: string }
  | { type: "deleteState"; key: string }
  | { type: "setInitialState"; key: string }
  | { type: "renameTransition"; key: string; id: string }
  | { type: "deleteTransition"; key: string }
  /** Removes the arrow designated by the `edge` key. The transition is kept. */
  | { type: "deleteExit"; edge: string }
  /** Links a state to the destination of an existing transition. */
  | { type: "addExit"; source: string; transitionKey: string }
  /** Creates a transition from `source` to `target` (two state keys). */
  | { type: "createTransition"; source: string; target: string; id: string }
  /** Gives cells their content; used by every paste. */
  | { type: "setPermissionMaps"; cells: CellValue[] }
  | ({ type: "changePermissionMaps"; cells: CellRef[] } & CellPatch)
  | { type: "addPermission"; name: string; createMaps: boolean }
  | { type: "removePermission"; name: string; removeMaps: boolean };

export interface Plan {
  /** Disjoint and non-contiguous; empty if nothing changes. */
  edits: TextEdit[];
  /** Nodes that change key: new key → old one. */
  nodeKeys?: Record<string, string>;
  /** Arrows that change key: new key → old one. */
  edgeKeys?: Record<string, string>;
  /** Entity to select next. */
  select?: EntityRef;
  /** Key of a variable whose block, in the workflow panel, is to be opened. */
  showVariable?: string;
  /** What the operation left out, to be reported. */
  notice?: string;
}

const transitionAt = (workflow: Workflow, key: string): Transition => findTransition(workflow, key) ?? gone();
const variableAt = (workflow: Workflow, key: string): Variable => findVariable(workflow, key) ?? gone();

const exitAt = (workflow: Workflow, edge: string) =>
  listExits(workflow).find(({ key }) => key === edge) ?? gone();

/** True if references to its id designate this element. */
function isFirst<T extends { id: string }>(entities: readonly T[], entity: T): boolean {
  return entities.find(({ id }) => id === entity.id) === entity;
}

const hasNamesake = <T extends { id: string }>(entities: readonly T[], entity: T): boolean =>
  entities.some((other) => other !== entity && other.id === entity.id);

export type IdKind = "state" | "transition" | "variable";

const ENTITIES = {
  state: { among: "states", one: "A state" },
  transition: { among: "transitions", one: "A transition" },
  variable: { among: "variables", one: "A variable" },
} as const;

/** Error message for a typed id, or `undefined` if it is valid. */
export function idError(workflow: Workflow, kind: IdKind, id: string, currentId?: string): string | undefined {
  if (id === currentId) {
    return undefined;
  }
  if (!/^[\w.\-]+$/.test(id)) {
    return "Id: only unaccented letters, digits, “_”, “.” and “-”.";
  }
  // The current state is recorded under this name, next to the variables.
  if (kind === "variable" && id === workflow.stateVariable) {
    return `“${id}” is the state variable of the workflow (state_variable).`;
  }
  const { among, one } = ENTITIES[kind];
  const taken: readonly { id: string }[] = workflow[among];
  if (taken.some((entity) => entity.id === id)) {
    return `${one} “${id}” already exists.`;
  }
  return undefined;
}

function checkId(workflow: Workflow, kind: IdKind, id: string, currentId?: string): void {
  const error = idError(workflow, kind, id, currentId);
  if (error) {
    fail(error);
  }
}

/** The states with an arrow to this transition, each one once. */
const statesUsing = (workflow: Workflow, transitionId: string): State[] =>
  workflow.states.filter((state) => state.exitTransitions.some((exit) => exit.transitionId === transitionId));

/** Text of the confirmation to ask for, or `null` if none is needed. */
export function impact(workflow: Workflow, operation: Operation): string | null {
  if (operation.type === "deleteState") {
    const state = stateAt(workflow, operation.key);
    if (!isFirst(workflow.states, state)) {
      return null;
    }
    const targeting = workflow.transitions.filter(({ newState }) => newState === state.id).map(({ id }) => id);
    const initial = workflow.initialState === state.id;
    if (targeting.length === 0 && !initial) {
      return null;
    }
    const lines = [
      targeting.length > 0 ? `Transitions targeting it (new_state): ${list(targeting)}.` : "",
      initial ? "It is the initial state of the workflow." : "",
      hasNamesake(workflow.states, state)
        ? "Another state has the same id: these references will designate it."
        : "These references will be kept and will no longer lead to any state.",
    ];
    return lines.filter(Boolean).join("\n");
  }
  if (operation.type === "deleteTransition") {
    const transition = transitionAt(workflow, operation.key);
    if (!isFirst(workflow.transitions, transition)) {
      return "It is a duplicate: no <exit-transition> designates it. Only this <transition> will be removed.";
    }
    const users = statesUsing(workflow, transition.id).map(({ id }) => id);
    if (users.length === 0) {
      return "No state uses it.";
    }
    return hasNamesake(workflow.transitions, transition)
      ? `Another transition has the same id: the <exit-transition> elements are kept and will designate it.\nStates concerned: ${list(users)}.`
      : `Its <exit-transition> elements will also be removed from the states: ${list(users)}.`;
  }
  if (operation.type === "deleteVariable") {
    return variableImpact(workflow, variableAt(workflow, operation.key));
  }
  if (operation.type === "removePermission") {
    return removalImpact(workflow, operation.name);
  }
  return null;
}

function variableImpact(workflow: Workflow, variable: Variable): string {
  const lines: string[] = [];
  if (hasNamesake(workflow.variables, variable)) {
    lines.push("Another variable has the same id: only this one will be removed.");
  } else {
    const worklists = new Set(
      matchesOf(workflow, variable.id).map(({ worklist }) => attributeValue(worklist, "worklist_id") ?? "?"),
    );
    if (worklists.size > 0) {
      lines.push(`Worklists filtering on it (<match>), left as they are: ${list([...worklists])}.`);
    }
    if (STANDARD_VARIABLES.includes(variable.id)) {
      lines.push("It is a standard variable, which holds the history.");
    }
  }
  return [...lines, "Expressions and scripts are not checked."].join("\n");
}

export function planOperation(document: XmlDocument, workflow: Workflow, operation: Operation): Plan {
  const plan = build(document, workflow, operation);
  const edits = coalesce(plan.edits);
  if (edits.length === 0) {
    return { ...plan, edits, nodeKeys: undefined, edgeKeys: undefined };
  }
  // Safety net: an unreadable result must never reach the document.
  buildWorkflow(parseXml(applyEdits(document.text, edits)));
  return { ...plan, edits };
}

function build(document: XmlDocument, workflow: Workflow, operation: Operation): Plan {
  switch (operation.type) {
    case "setWorkflow":
      return { edits: setWorkflow(document, operation.changes) };
    case "setState":
      return { edits: setState(document, workflow, operation.key, operation.changes) };
    case "setTransition":
      return { edits: setTransition(document, workflow, operation.key, operation.changes) };
    case "setVariable":
      return { edits: setVariable(document, workflow, operation.key, operation.changes) };
    case "createVariable":
      return createVariable(document, workflow, operation.id);
    case "deleteVariable":
      return { edits: removeElement(document, variableAt(workflow, operation.key).source) };
    case "createState":
      return createState(document, workflow, operation.id);
    case "duplicateState":
      return duplicateState(document, workflow, operation.key, operation.id);
    case "renameState":
      return renameState(document, workflow, operation.key, operation.id);
    case "deleteState":
      return { edits: removeElement(document, stateAt(workflow, operation.key).source) };
    case "setInitialState":
      return { edits: write(workflow.source, "initial_state", stateAt(workflow, operation.key).id) };
    case "renameTransition":
      return renameTransition(document, workflow, operation.key, operation.id);
    case "deleteTransition":
      return { edits: deleteTransition(document, workflow, operation.key) };
    case "deleteExit":
      return { edits: removeElement(document, exitAt(workflow, operation.edge).exit.source) };
    case "addExit": {
      const transition = transitionAt(workflow, operation.transitionKey);
      if (!isFirst(workflow.transitions, transition)) {
        fail(`“${transition.id}” is duplicated: an arrow would designate the first occurrence.`);
      }
      return {
        edits: addExit(document, stateAt(workflow, operation.source), transition.id),
        select: { kind: "transition", key: operation.transitionKey },
      };
    }
    case "createTransition":
      return createTransition(document, workflow, operation);
    case "setPermissionMaps":
      return setPermissionMaps(document, workflow, operation.cells);
    case "changePermissionMaps":
      return changePermissionMaps(document, workflow, operation.cells, operation);
    case "addPermission":
      return { edits: addPermission(document, workflow, operation.name, operation.createMaps) };
    case "removePermission":
      return { edits: removePermission(document, workflow, operation.name, operation.removeMaps) };
  }
}

/** Each step reads the document left by the previous one. */
type Step = (document: XmlDocument, workflow: Workflow) => TextEdit[];

/**
 * Chains steps whose edits could overlap if they were computed on the same
 * text.
 */
function sequence(document: XmlDocument, steps: Step[]): TextEdit[] {
  let current = document;
  let applied = 0;
  let only: TextEdit[] = [];
  for (const step of steps) {
    const edits = step(current, buildWorkflow(current));
    if (edits.length > 0) {
      current = parseXml(applyEdits(current.text, edits));
      applied++;
      only = edits;
    }
  }
  // A single step wrote: its edits apply to the original text.
  return applied <= 1 ? only : diffEdit(document.text, current.text);
}

interface Described {
  source: Element;
  descriptionSource: Element | null;
}

/** Updates the description where it is written, otherwise creates `<description>`. */
function setDescription(document: XmlDocument, entity: Described, value: string): TextEdit[] {
  if (attributeValue(entity.source, "description") !== undefined) {
    return write(entity.source, "description", value);
  }
  if (entity.descriptionSource) {
    return setText(document, entity.descriptionSource, value);
  }
  return value.trim() === ""
    ? []
    : insertChild(document, entity.source, elementXml("description", [], value.trim()), "first");
}

function descriptionStep(value: string | undefined, find: (workflow: Workflow) => Described): Step[] {
  return value === undefined ? [] : [(document, workflow) => setDescription(document, find(workflow), value)];
}

function setWorkflow(document: XmlDocument, changes: WorkflowChanges): TextEdit[] {
  if (changes.workflowId === "") {
    fail("workflow_id cannot be empty.");
  }
  return sequence(document, [
    (_, { source }) => [
      ...write(source, "workflow_id", changes.workflowId),
      ...write(source, "title", changes.title),
      ...write(source, "state_variable", changes.stateVariable),
      ...write(source, "initial_state", changes.initialState),
      ...writeFlag(source, "manager_bypass", changes.managerBypass),
    ],
    ...descriptionStep(changes.description, (workflow) => workflow),
  ]);
}

function setState(document: XmlDocument, workflow: Workflow, key: string, changes: StateChanges): TextEdit[] {
  stateAt(workflow, key);
  return sequence(document, [
    (_, workflow) => write(stateAt(workflow, key).source, "title", changes.title),
    ...descriptionStep(changes.description, (workflow) => stateAt(workflow, key)),
  ]);
}

function setTransition(
  document: XmlDocument,
  workflow: Workflow,
  key: string,
  changes: TransitionChanges,
): TextEdit[] {
  transitionAt(workflow, key);
  const { action, guard } = changes;
  return sequence(document, [
    (_, workflow) => {
      const { source } = transitionAt(workflow, key);
      return [
        ...write(source, "title", changes.title),
        ...write(source, "new_state", changes.newState),
        ...write(source, "trigger", changes.trigger),
        ...write(source, "before_script", changes.beforeScript),
        ...write(source, "after_script", changes.afterScript),
      ];
    },
    ...descriptionStep(changes.description, (workflow) => transitionAt(workflow, key)),
    ...(action ? actionSteps(key, action) : []),
    ...(guard ? guardSteps(workflow, (current) => transitionAt(current, key), "action", guard) : []),
  ]);
}

function actionSteps(key: string, changes: ActionChanges): Step[] {
  const create: Step = (document, workflow) => {
    const { source, action, guard } = transitionAt(workflow, key);
    if (action || Object.values(changes).every((value) => !value)) {
      return [];
    }
    // Without the “workflow” category, Plone does not offer the action.
    const { url = "", category = "workflow", icon = "", text = "" } = changes;
    const xml = elementXml(
      "action",
      [
        ["url", url],
        ["category", category],
        ["icon", icon],
      ],
      text.trim(),
    );
    return insertChild(document, source, xml, guard ? { before: guard.source } : "last");
  };
  const update: Step = (document, workflow) => {
    const { action } = transitionAt(workflow, key);
    if (!action) {
      return [];
    }
    return [
      ...write(action.source, "url", changes.url),
      ...write(action.source, "category", changes.category),
      ...write(action.source, "icon", changes.icon),
      ...(changes.text === undefined ? [] : setText(document, action.source, changes.text)),
    ];
  };
  // After a creation, the values are already written: the update does nothing.
  return [create, update];
}

// Guard

interface Guarded {
  source: Element;
  guard: Guard | null;
}

const GUARD_LISTS = [
  { field: "permissions", name: "guard-permission" },
  { field: "roles", name: "guard-role" },
  { field: "groups", name: "guard-group" },
] as const;

type GuardList = (typeof GUARD_LISTS)[number];

const GUARD_ORDER = ["guard-permission", "guard-role", "guard-group", "guard-expression"];

/** Before the first element that comes later in `GUARD_ORDER`, otherwise at the end. */
function guardPosition(guard: Element, name: string): InsertPosition {
  const rank = GUARD_ORDER.indexOf(name);
  const next = guard.children.find((child) => GUARD_ORDER.indexOf(child.name) > rank);
  return next ? { before: next } : "last";
}

/** `after`: the child that a `<guard>` to be created follows. */
function guardSteps(
  workflow: Workflow,
  find: (workflow: Workflow) => Guarded,
  after: string,
  changes: GuardChanges,
): Step[] {
  const wantsContent =
    Boolean(changes.expression?.trim()) ||
    GUARD_LISTS.some(({ field }) => changes[field]?.some((value) => value.trim() !== ""));

  const create: Step = (document, workflow) => {
    const { source, guard } = find(workflow);
    if (guard || !wantsContent) {
      return [];
    }
    const sibling = source.children.find(({ name }) => name === after);
    return insertChild(document, source, "<guard>\n</guard>", sibling ? { after: sibling } : "last");
  };

  // The other steps do not touch a list: its changes are known in advance.
  const lists = GUARD_LISTS.flatMap((list) => {
    const wanted = changes[list.field]?.map((value) => value.trim()).filter(Boolean);
    if (!wanted) {
      return [];
    }
    const current = find(workflow).guard?.[list.field].map(({ value }) => value) ?? [];
    return listChanges(current, wanted).map((change) => listStep(find, list, change));
  });

  const expression = changes.expression?.trim();
  const expressionStep: Step[] =
    expression === undefined
      ? []
      : [
          (document, workflow) => {
            const { guard } = find(workflow);
            if (!guard) {
              return [];
            }
            const current = guard.expression;
            if (current) {
              return expression === ""
                ? removeElement(document, current.source)
                : setText(document, current.source, expression);
            }
            return expression === ""
              ? []
              : insertChild(
                  document,
                  guard.source,
                  elementXml("guard-expression", [], expression),
                  guardPosition(guard.source, "guard-expression"),
                );
          },
        ];

  return [create, ...lists, ...expressionStep];
}

type ListChange =
  | { kind: "replace" | "insert"; index: number; value: string }
  | { kind: "remove"; index: number };

/**
 * Changes leading from `current` to `wanted` while keeping the longest common
 * subsequence. The indexes take previous changes into account.
 */
export function listChanges(current: readonly string[], wanted: readonly string[]): ListChange[] {
  // Length of the common subsequence of the list tails.
  const common = Array.from({ length: current.length + 1 }, () => new Array<number>(wanted.length + 1).fill(0));
  for (let i = current.length - 1; i >= 0; i--) {
    for (let j = wanted.length - 1; j >= 0; j--) {
      common[i]![j] =
        current[i] === wanted[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }

  const changes: ListChange[] = [];
  let i = 0;
  let j = 0;
  let index = 0;
  let removed = 0;
  let added: string[] = [];
  // Between two kept values, a removed one and an added one make a replacement.
  const flush = () => {
    for (let paired = Math.min(removed, added.length); paired > 0; paired--, removed--) {
      changes.push({ kind: "replace", index: index++, value: added.shift()! });
    }
    for (; removed > 0; removed--) {
      changes.push({ kind: "remove", index });
    }
    for (const value of added) {
      changes.push({ kind: "insert", index: index++, value });
    }
    added = [];
  };
  while (i < current.length || j < wanted.length) {
    if (i < current.length && j < wanted.length && current[i] === wanted[j]) {
      flush();
      index++;
      i++;
      j++;
    } else if (j >= wanted.length || (i < current.length && common[i + 1]![j]! >= common[i]![j + 1]!)) {
      removed++;
      i++;
    } else {
      added.push(wanted[j++]!);
    }
  }
  flush();
  return changes;
}

/** Applies a change to the list of `<guard-…>` elements of the same name. */
function listStep(find: (workflow: Workflow) => Guarded, { field, name }: GuardList, change: ListChange): Step {
  return (document, workflow) => {
    const { guard } = find(workflow);
    if (!guard) {
      return [];
    }
    const values = guard[field];
    const target = values[change.index]?.source;
    if (change.kind === "remove") {
      return removeElement(document, target!);
    }
    if (change.kind === "replace") {
      return setText(document, target!, change.value);
    }
    const last = values.at(-1)?.source;
    const position: InsertPosition = target
      ? { before: target }
      : last
        ? { after: last }
        : guardPosition(guard.source, name);
    return insertChild(document, guard.source, elementXml(name, [], change.value), position);
  };
}

// Variables

/** A variable written as in exports, with an empty default and guard. */
function variableXml(document: XmlDocument, id: string): string {
  const step = (name: string) => usualIndent(document, "variable", name);
  const attributes: [string, string][] = [
    ["variable_id", id],
    ["for_catalog", "False"],
    ["for_status", "True"],
    ["update_always", "True"],
  ];
  return [
    elementXml("variable", attributes).replace(/\/>$/, ">"),
    `${step("description")}<description></description>`,
    `${step("default")}<default>`,
    `${step("default")}</default>`,
    `${step("guard")}<guard>`,
    `${step("guard")}</guard>`,
    "</variable>",
  ].join("\n");
}

function createVariable(document: XmlDocument, workflow: Workflow, id: string): Plan {
  checkId(workflow, "variable", id);
  return {
    edits: insertChild(document, workflow.source, variableXml(document, id), rootPosition(workflow.source, "variable")),
    select: { kind: "workflow" },
    showVariable: id,
  };
}

function setVariable(document: XmlDocument, workflow: Workflow, key: string, changes: VariableChanges): TextEdit[] {
  variableAt(workflow, key);
  const { guard } = changes;
  const fallback = changes.default;
  return sequence(document, [
    (_, workflow) => {
      const { source } = variableAt(workflow, key);
      return [
        ...writeFlag(source, "for_catalog", changes.forCatalog),
        ...writeFlag(source, "for_status", changes.forStatus),
        ...writeFlag(source, "update_always", changes.updateAlways),
      ];
    },
    ...descriptionStep(changes.description, (workflow) => variableAt(workflow, key)),
    ...(fallback === undefined
      ? []
      : [(current: XmlDocument, model: Workflow) => setDefault(current, variableAt(model, key), fallback)]),
    ...(guard ? guardSteps(workflow, (current) => variableAt(current, key), "default", guard) : []),
  ]);
}

function setDefault(document: XmlDocument, variable: Variable, changes: Partial<DefaultValue> | null): TextEdit[] {
  if (!isDefaultEditable(document, variable)) {
    fail("The <default> of this variable has unmanaged content: edit it in the XML.");
  }
  const container = variable.source.children.find(({ name }) => name === "default");
  const current = variable.default;
  if (changes === null) {
    if (!container) {
      return [];
    }
    if (container.children.length > (current ? 1 : 0)) {
      fail("<default> contains other elements: remove it in the XML.");
    }
    keepComments(document, container);
    return removeElement(document, container);
  }

  const wanted: DefaultValue = {
    kind: changes.kind ?? current?.kind ?? "value",
    text: (changes.text ?? current?.text ?? "").trim(),
    type: changes.type ?? (current ? (attributeValue(current.source, "type") ?? "") : ""),
  };
  const typed: [string, string][] = wanted.kind === "value" && wanted.type !== "" ? [["type", wanted.type]] : [];
  const xml = elementXml(wanted.kind, typed, wanted.text);

  if (current) {
    if (current.source.name !== wanted.kind) {
      keepComments(document, current.source);
      // Only the element changes: the whitespace lines around it are kept.
      return [{ start: current.source.start, end: current.source.end, newText: xml.replace(/\r?\n/g, document.eol) }];
    }
    return [
      ...(wanted.kind === "value" ? write(current.source, "type", wanted.type) : []),
      ...setText(document, current.source, wanted.text),
    ];
  }
  if (container) {
    return insertChild(document, container, xml);
  }
  const step = usualIndent(document, "default", wanted.kind);
  const description = variable.source.children.find(({ name }) => name === "description");
  return insertChild(
    document,
    variable.source,
    `<default>\n${step}${xml}\n</default>`,
    description ? { after: description } : "first",
  );
}

// States

function createState(document: XmlDocument, workflow: Workflow, id: string): Plan {
  checkId(workflow, "state", id);
  const xml = `<state state_id="${id}" title="${id}">\n</state>`;
  return {
    edits: insertChild(document, workflow.source, xml, rootPosition(workflow.source, "state")),
    select: { kind: "state", key: id },
  };
}

function duplicateState(document: XmlDocument, workflow: Workflow, key: string, id: string): Plan {
  const state = stateAt(workflow, key);
  checkId(workflow, "state", id);
  const { source } = state;
  // The copy is first brought back to a zero indentation.
  const copy = parseXml(reindent(document.text.slice(source.start, source.end), source.lineIndent, "", "\n"));
  const renamed = applyEdits(copy.text, [
    ...setAttr(copy.root, "state_id", id),
    ...(attributeValue(copy.root, "title") === state.id ? setAttr(copy.root, "title", id) : []),
  ]);
  return {
    edits: insertChild(document, workflow.source, renamed, rootPosition(workflow.source, "state")),
    select: { kind: "state", key: id },
  };
}

/** The `<match>` elements of worklists filtering on this variable. */
function matchesOf(workflow: Workflow, variable: string): { worklist: Element; match: Element }[] {
  return workflow.raw
    .filter(({ name }) => name === "worklist")
    .flatMap((worklist) =>
      worklist.children
        .filter((child) => child.name === "match" && attributeValue(child, "name") === variable)
        .map((match) => ({ worklist, match })),
    );
}

function renameState(document: XmlDocument, workflow: Workflow, key: string, id: string): Plan {
  const state = stateAt(workflow, key);
  checkId(workflow, "state", id, state.id);
  if (id === state.id) {
    return { edits: [] };
  }
  const edits = setAttr(state.source, "state_id", id);
  if (isFirst(workflow.states, state)) {
    for (const { source, newState } of workflow.transitions) {
      if (newState === state.id) {
        edits.push(...setAttr(source, "new_state", id));
      }
    }
    if (workflow.initialState === state.id) {
      edits.push(...setAttr(workflow.source, "initial_state", id));
    }
    for (const { match } of matchesOf(workflow, workflow.stateVariable)) {
      const values = attributeValue(match, "values");
      if (values !== undefined) {
        // `values` is a list separated by “;”.
        const renamed = values
          .split(";")
          .map((value) => (value.trim() === state.id ? value.replace(state.id, id) : value))
          .join(";");
        edits.push(...setAttr(match, "values", renamed));
      }
    }
  }

  const renamed = buildWorkflow(parseXml(applyEdits(document.text, edits)));
  const before = stateKeys(workflow);
  const after = stateKeys(renamed);
  return {
    edits,
    nodeKeys: changedKeys(before, after),
    edgeKeys: changedKeys(edgeKeysOf(workflow), edgeKeysOf(renamed)),
    select: { kind: "state", key: after[before.indexOf(key)]! },
  };
}

/**
 * Keys that change: new → old. A rename keeps the rank of each element; the
 * comparison also covers `id#2` becoming `id`.
 */
const changedKeys = (before: string[], after: string[]): Record<string, string> =>
  Object.fromEntries(
    after.flatMap((newKey, index) => (newKey === before[index] ? [] : [[newKey, before[index]!] as const])),
  );

const edgeKeysOf = (workflow: Workflow): string[] => listExits(workflow).map(({ key }) => key);

// Transitions

function renameTransition(document: XmlDocument, workflow: Workflow, key: string, id: string): Plan {
  const transition = transitionAt(workflow, key);
  checkId(workflow, "transition", id, transition.id);
  if (id === transition.id) {
    return { edits: [] };
  }
  const edits = setAttr(transition.source, "transition_id", id);
  if (isFirst(workflow.transitions, transition)) {
    for (const { exit } of listExits(workflow)) {
      if (exit.transitionId === transition.id) {
        edits.push(...setAttr(exit.source, "transition_id", id));
      }
    }
  }
  const index = transitionKeys(workflow).indexOf(key);
  const renamed = buildWorkflow(parseXml(applyEdits(document.text, edits)));
  return {
    edits,
    edgeKeys: changedKeys(edgeKeysOf(workflow), edgeKeysOf(renamed)),
    select: { kind: "transition", key: transitionKeys(renamed)[index]! },
  };
}

function deleteTransition(document: XmlDocument, workflow: Workflow, key: string): TextEdit[] {
  const transition = transitionAt(workflow, key);
  const edits = removeElement(document, transition.source);
  if (isFirst(workflow.transitions, transition) && !hasNamesake(workflow.transitions, transition)) {
    for (const { exit } of listExits(workflow)) {
      if (exit.transitionId === transition.id) {
        edits.push(...removeElement(document, exit.source));
      }
    }
  }
  return edits;
}

/** The `<exit-transition>` follows the others, or the `<description>`, before the permissions. */
function addExit(document: XmlDocument, state: State, transitionId: string): TextEdit[] {
  if (state.exitTransitions.some((exit) => exit.transitionId === transitionId)) {
    return [];
  }
  const previous =
    state.exitTransitions.at(-1)?.source ?? state.source.children.find(({ name }) => name === "description");
  return insertChild(
    document,
    state.source,
    elementXml("exit-transition", [["transition_id", transitionId]]),
    previous ? { after: previous } : "first",
  );
}

/** A transition written as in exports, with an empty guard. */
function transitionXml(document: XmlDocument, id: string, newState: string): string {
  const actionStep = usualIndent(document, "transition", "action");
  const guardStep = usualIndent(document, "transition", "guard");
  const attributes: [string, string][] = [
    ["transition_id", id],
    ["title", id],
    ["new_state", newState],
    ["trigger", "USER"],
    ["before_script", ""],
    ["after_script", ""],
  ];
  const action = elementXml(
    "action",
    [
      ["url", ""],
      ["category", "workflow"],
      ["icon", ""],
    ],
    id,
  );
  return [
    elementXml("transition", attributes).replace(/\/>$/, ">"),
    `${actionStep}${action}`,
    `${guardStep}<guard>`,
    `${guardStep}</guard>`,
    "</transition>",
  ].join("\n");
}

function createTransition(
  document: XmlDocument,
  workflow: Workflow,
  { source, target, id }: { source: string; target: string; id: string },
): Plan {
  const from = stateAt(workflow, source);
  const to = stateAt(workflow, target);
  if (!isFirst(workflow.states, to)) {
    fail(`“${to.id}” is duplicated: new_state would designate the first occurrence.`);
  }
  checkId(workflow, "transition", id);
  return {
    edits: [
      ...addExit(document, from, id),
      ...insertChild(
        document,
        workflow.source,
        transitionXml(document, id, to.id),
        rootPosition(workflow.source, "transition"),
      ),
    ],
    select: { kind: "transition", key: id },
  };
}
