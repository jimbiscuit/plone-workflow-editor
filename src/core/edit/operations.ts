// Opérations métier de l'éditeur. Chacune est pure : elle lit le document courant
// et renvoie des modifications ciblées, sans jamais re-sérialiser le XML.
//
// Une opération désigne un élément par sa clé. Les références (`new_state`,
// `<exit-transition>`, `initial_state`) désignent la première occurrence d'un
// identifiant, comme dans la vue.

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

// Dans les `changes`, seuls les champs présents sont écrits : une vue périmée ne
// peut pas écraser les autres.

export interface GuardChanges {
  permissions?: string[];
  roles?: string[];
  groups?: string[];
  /** `""` retire `<guard-expression>`. */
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
  /** Attribut `type` de `<value>`. */
  type: string;
}

export interface VariableChanges {
  description?: string;
  forCatalog?: boolean;
  forStatus?: boolean;
  updateAlways?: boolean;
  /** `null` retire `<default>`. */
  default?: Partial<DefaultValue> | null;
  guard?: GuardChanges;
}

/** Une opération complète : les saisies et confirmations ont déjà eu lieu. */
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
  /** Retire la flèche désignée par la clé `edge`. La transition est conservée. */
  | { type: "deleteExit"; edge: string }
  /** Relie un état à la destination d'une transition existante. */
  | { type: "addExit"; source: string; transitionKey: string }
  /** Crée une transition de `source` vers `target` (deux clés d'état). */
  | { type: "createTransition"; source: string; target: string; id: string }
  /** Donne leur contenu à des cases ; sert à tous les collages. */
  | { type: "setPermissionMaps"; cells: CellValue[] }
  | ({ type: "changePermissionMaps"; cells: CellRef[] } & CellPatch)
  | { type: "addPermission"; name: string; createMaps: boolean }
  | { type: "removePermission"; name: string; removeMaps: boolean };

export interface Plan {
  /** Disjointes et non contiguës ; vide si rien ne change. */
  edits: TextEdit[];
  /** Nœuds qui changent de clé : nouvelle clé → ancienne. */
  nodeKeys?: Record<string, string>;
  /** Flèches qui changent de clé : nouvelle clé → ancienne. */
  edgeKeys?: Record<string, string>;
  /** Entité à sélectionner ensuite. */
  select?: EntityRef;
  /** Clé d'une variable dont le bloc, dans le panneau du workflow, est à ouvrir. */
  showVariable?: string;
  /** Ce que l'opération a laissé de côté, à signaler. */
  notice?: string;
}

const transitionAt = (workflow: Workflow, key: string): Transition => findTransition(workflow, key) ?? gone();
const variableAt = (workflow: Workflow, key: string): Variable => findVariable(workflow, key) ?? gone();

const exitAt = (workflow: Workflow, edge: string) =>
  listExits(workflow).find(({ key }) => key === edge) ?? gone();

/** Vrai si les références à son identifiant désignent cet élément. */
function isFirst<T extends { id: string }>(entities: readonly T[], entity: T): boolean {
  return entities.find(({ id }) => id === entity.id) === entity;
}

const hasNamesake = <T extends { id: string }>(entities: readonly T[], entity: T): boolean =>
  entities.some((other) => other !== entity && other.id === entity.id);

export type IdKind = "state" | "transition" | "variable";

const ENTITIES = {
  state: { among: "states", one: "Un état" },
  transition: { among: "transitions", one: "Une transition" },
  variable: { among: "variables", one: "Une variable" },
} as const;

/** Message d'erreur pour un identifiant saisi, ou `undefined` s'il convient. */
export function idError(workflow: Workflow, kind: IdKind, id: string, currentId?: string): string | undefined {
  if (id === currentId) {
    return undefined;
  }
  if (!/^[\w.\-]+$/.test(id)) {
    return "Identifiant : lettres sans accent, chiffres, « _ », « . » et « - » seulement.";
  }
  // L'état courant est enregistré sous ce nom, à côté des variables.
  if (kind === "variable" && id === workflow.stateVariable) {
    return `« ${id} » est la variable d'état du workflow (state_variable).`;
  }
  const { among, one } = ENTITIES[kind];
  const taken: readonly { id: string }[] = workflow[among];
  if (taken.some((entity) => entity.id === id)) {
    return `${one} « ${id} » existe déjà.`;
  }
  return undefined;
}

function checkId(workflow: Workflow, kind: IdKind, id: string, currentId?: string): void {
  const error = idError(workflow, kind, id, currentId);
  if (error) {
    fail(error);
  }
}

/** Les états d'où part une flèche vers cette transition, chacun une fois. */
const statesUsing = (workflow: Workflow, transitionId: string): State[] =>
  workflow.states.filter((state) => state.exitTransitions.some((exit) => exit.transitionId === transitionId));

/** Texte de la confirmation à demander, ou `null` s'il n'en faut pas. */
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
      targeting.length > 0 ? `Transitions qui le ciblent (new_state) : ${list(targeting)}.` : "",
      initial ? "C'est l'état initial du workflow." : "",
      hasNamesake(workflow.states, state)
        ? "Un autre état porte le même identifiant : ces références le désigneront."
        : "Ces références seront conservées et ne mèneront plus à aucun état.",
    ];
    return lines.filter(Boolean).join("\n");
  }
  if (operation.type === "deleteTransition") {
    const transition = transitionAt(workflow, operation.key);
    if (!isFirst(workflow.transitions, transition)) {
      return "C'est un doublon : aucun <exit-transition> ne le désigne. Seule cette <transition> sera retirée.";
    }
    const users = statesUsing(workflow, transition.id).map(({ id }) => id);
    if (users.length === 0) {
      return "Aucun état ne l'utilise.";
    }
    return hasNamesake(workflow.transitions, transition)
      ? `Une autre transition porte le même identifiant : les <exit-transition> sont conservés et la désigneront.\nÉtats concernés : ${list(users)}.`
      : `Ses <exit-transition> seront aussi retirés des états : ${list(users)}.`;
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
    lines.push("Une autre variable porte le même identifiant : seule celle-ci sera retirée.");
  } else {
    const worklists = new Set(
      matchesOf(workflow, variable.id).map(({ worklist }) => attributeValue(worklist, "worklist_id") ?? "?"),
    );
    if (worklists.size > 0) {
      lines.push(`Worklists qui filtrent sur elle (<match>), laissées telles quelles : ${list([...worklists])}.`);
    }
    if (STANDARD_VARIABLES.includes(variable.id)) {
      lines.push("C'est une variable standard, qui tient l'historique.");
    }
  }
  return [...lines, "Les expressions et les scripts ne sont pas vérifiés."].join("\n");
}

export function planOperation(document: XmlDocument, workflow: Workflow, operation: Operation): Plan {
  const plan = build(document, workflow, operation);
  const edits = coalesce(plan.edits);
  if (edits.length === 0) {
    return { ...plan, edits, nodeKeys: undefined, edgeKeys: undefined };
  }
  // Filet de sécurité : un résultat illisible ne doit jamais atteindre le document.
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
        fail(`« ${transition.id} » est en double : une flèche désignerait la première occurrence.`);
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

/** Une étape lit le document laissé par la précédente. */
type Step = (document: XmlDocument, workflow: Workflow) => TextEdit[];

/**
 * Enchaîne des étapes dont les modifications pourraient se chevaucher si elles
 * étaient calculées sur le même texte.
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
  // Une seule étape a écrit : ses modifications portent sur le texte d'origine.
  return applied <= 1 ? only : diffEdit(document.text, current.text);
}

interface Described {
  source: Element;
  descriptionSource: Element | null;
}

/** Met à jour la description là où elle est écrite, sinon crée `<description>`. */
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
    fail("workflow_id ne peut pas être vide.");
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
    // Sans catégorie « workflow », Plone ne propose pas l'action.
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
  // Après une création, les valeurs sont déjà écrites : la mise à jour ne fait rien.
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

/** Avant le premier élément qui vient plus loin dans `GUARD_ORDER`, sinon à la fin. */
function guardPosition(guard: Element, name: string): InsertPosition {
  const rank = GUARD_ORDER.indexOf(name);
  const next = guard.children.find((child) => GUARD_ORDER.indexOf(child.name) > rank);
  return next ? { before: next } : "last";
}

/** `after` : l'enfant que suit un `<guard>` à créer. */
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

  // Les autres étapes ne touchent pas une liste : ses changements sont connus d'avance.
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
 * Changements qui mènent de `current` à `wanted` en gardant la plus longue suite
 * commune. Les index tiennent compte des changements précédents.
 */
export function listChanges(current: readonly string[], wanted: readonly string[]): ListChange[] {
  // Longueur de la suite commune des fins de listes.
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
  // Entre deux valeurs gardées, une valeur retirée et une ajoutée font un remplacement.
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

/** Applique un changement à la liste des `<guard-…>` de même nom. */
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

/** Une variable écrite comme dans les exports, avec un default et un guard vides. */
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
    fail("Le <default> de cette variable a un contenu non géré : modifiez-le dans le XML.");
  }
  const container = variable.source.children.find(({ name }) => name === "default");
  const current = variable.default;
  if (changes === null) {
    if (!container) {
      return [];
    }
    if (container.children.length > (current ? 1 : 0)) {
      fail("<default> contient d'autres éléments : retirez-le dans le XML.");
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
      // Seul l'élément change : les lignes de blancs autour de lui sont gardées.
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

// États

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
  // La copie est d'abord ramenée à une indentation nulle.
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

/** Les `<match>` des worklists qui filtrent sur cette variable. */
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
        // `values` est une liste séparée par des « ; ».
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
 * Clés qui changent : nouvelle → ancienne. Un renommage garde le rang de chaque
 * élément ; la comparaison couvre aussi `id#2` qui devient `id`.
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

/** L'`<exit-transition>` suit les autres, ou la `<description>`, avant les permissions. */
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

/** Une transition écrite comme dans les exports, avec un guard vide. */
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
    fail(`« ${to.id} » est en double : new_state désignerait la première occurrence.`);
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
