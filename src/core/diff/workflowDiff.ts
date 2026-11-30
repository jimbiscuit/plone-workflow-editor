import { sameValue } from "../edit/permissions";
import type { Guard, PermissionMap, State, Transition, Variable, Workflow } from "../model/dcworkflow";
import { cellValue, permissionRows } from "../view/permissions";
import { uniqueKeys } from "../view/keys";
import type { GuardView, StateView, TransitionView, VariableView, WorkflowView } from "../view/workflowView";
import type { XmlDocument } from "../xml/tree";
import { canonical, diffRaw, noRawDiff } from "./canonical";
import { deletedAmong } from "./deleted";
import { findRenames, type Renames } from "./renames";
import { type CellDiff, cellKey, type EntityDiff, type NodeRef, type PresentKind, type WorkflowDiff } from "./types";

/** Une version d'un `definition.xml`. La vue est celle de `buildView`. */
export interface DiffSide {
  document: XmlDocument;
  workflow: Workflow;
  view: WorkflowView;
}

/** Une entité, vue et modèle. */
export interface Entry<V, M> {
  view: V;
  model: M;
}

export const entries = <V extends { key: string }, M>(views: readonly V[], models: readonly M[]) =>
  new Map<string, Entry<V, M>>(views.map((view, index) => [view.key, { view, model: models[index]! }]));

const added = (): EntityDiff => entity("added");

function entity(kind: PresentKind): EntityDiff {
  return { kind, fields: {}, lists: {}, raw: noRawDiff(), guardRaw: noRawDiff(), renamedFrom: null };
}

const isEmpty = ({ fields, lists, raw, guardRaw, renamedFrom }: EntityDiff): boolean =>
  renamedFrom === null &&
  [fields, lists].every((record) => Object.keys(record).length === 0) &&
  [raw, guardRaw].every((diff) => diff.added.length === 0 && diff.removed.length === 0);

type Scalar = string | boolean;

/** Les booléens s'écrivent comme dans le XML. */
const written = (value: Scalar): string => (typeof value === "string" ? value : value ? "True" : "False");

/** `renamed` : la valeur qu'un renommage a donnée à l'ancienne n'est pas un changement. */
function compare(
  diff: EntityDiff,
  before: Record<string, Scalar>,
  after: Record<string, Scalar>,
  renamed: Record<string, ReadonlyMap<string, string>> = {},
): void {
  for (const [field, old] of Object.entries(before)) {
    const now = after[field]!;
    if (old !== now && renamed[field]?.get(old as string) !== now) {
      diff.fields[field] = written(old);
    }
  }
}

function compareSets(diff: EntityDiff, name: string, before: readonly string[], after: readonly string[]): void {
  const old = new Set(before);
  const now = new Set(after);
  const change = {
    added: [...now].filter((value) => !old.has(value)),
    removed: [...old].filter((value) => !now.has(value)),
  };
  if (change.added.length > 0 || change.removed.length > 0) {
    diff.lists[name] = change;
  }
}

/** Sans `<guard>`, comme avec un `<guard>` vide. */
function compareGuards(
  diff: EntityDiff,
  base: DiffSide,
  before: Entry<{ guard: GuardView | null }, { guard: Guard | null }>,
  current: DiffSide,
  after: Entry<{ guard: GuardView | null }, { guard: Guard | null }>,
): void {
  compare(
    diff,
    { "guard.expression": before.view.guard?.expression ?? "" },
    { "guard.expression": after.view.guard?.expression ?? "" },
  );
  for (const list of ["permissions", "roles", "groups"] as const) {
    compareSets(diff, `guard.${list}`, before.view.guard?.[list] ?? [], after.view.guard?.[list] ?? []);
  }
  diff.guardRaw = diffRaw(
    { document: base.document, elements: before.model.guard?.raw ?? [] },
    before.view.guard?.raw ?? [],
    { document: current.document, elements: after.model.guard?.raw ?? [] },
  );
}

/** Une map sans tenir compte de l'ordre ni des doublons de ses rôles. */
const canonicalMap = (document: XmlDocument, map: PermissionMap): string =>
  JSON.stringify([
    map.name,
    map.acquired,
    [...new Set(map.roles.map(({ value }) => value))].sort(),
    map.raw.map((element) => canonical(document, element)).sort(),
  ]);

/** La première map de chaque permission, la seule affichée, puis les autres. */
function splitMaps(maps: readonly PermissionMap[]) {
  const first = new Map<string, PermissionMap>();
  const others: PermissionMap[] = [];
  for (const map of maps) {
    if (first.has(map.name)) {
      others.push(map);
    } else {
      first.set(map.name, map);
    }
  }
  return { first, others };
}

export type StateEntry = Entry<StateView, State>;
export type TransitionEntry = Entry<TransitionView, Transition>;
type VariableEntry = Entry<VariableView, Variable>;

/** Les propriétés d'un état et ses permissions. Ses sorties sont des flèches. */
export function diffState(
  base: DiffSide,
  before: StateEntry,
  current: DiffSide,
  after: StateEntry,
): { diff: EntityDiff; cells: CellDiff[] } {
  const diff = entity("modified");
  compare(
    diff,
    { title: before.view.title, description: before.view.description },
    { title: after.view.title, description: after.view.description },
  );
  diff.raw = diffRaw({ document: base.document, elements: before.model.raw }, before.view.raw, {
    document: current.document,
    elements: after.model.raw,
  });

  const old = splitMaps(before.model.permissionMaps);
  const now = splitMaps(after.model.permissionMaps);
  const cells: CellDiff[] = [];
  for (const permission of new Set([...old.first.keys(), ...now.first.keys()])) {
    const was = cellValue(before.view, permission);
    const is = cellValue(after.view, permission);
    const unknown = (document: XmlDocument, map: PermissionMap | undefined) =>
      JSON.stringify(map?.raw.map((element) => canonical(document, element)).sort() ?? []);
    if (
      sameValue(was, is) &&
      unknown(base.document, old.first.get(permission)) === unknown(current.document, now.first.get(permission))
    ) {
      continue;
    }
    const kind = was === null ? "added" : is === null ? "deleted" : "modified";
    cells.push({ stateKey: after.view.key, permission, kind, before: was });
  }
  return { diff, cells };
}

/** Les maps en double, que l'éditeur ne montre pas, ne marquent que leur état. */
const hiddenMaps = (document: XmlDocument, state: State): string =>
  JSON.stringify(
    splitMaps(state.permissionMaps)
      .others.map((map) => canonicalMap(document, map))
      .sort(),
  );

export function diffTransition(
  base: DiffSide,
  before: TransitionEntry,
  current: DiffSide,
  after: TransitionEntry,
  stateRenames: ReadonlyMap<string, string>,
): EntityDiff {
  const diff = entity("modified");
  const fields = ({ view }: TransitionEntry) => ({
    title: view.title,
    description: view.description,
    newState: view.newState,
    trigger: view.trigger,
    beforeScript: view.beforeScript,
    afterScript: view.afterScript,
    "action.text": view.action?.text ?? "",
    "action.url": view.action?.url ?? "",
    "action.category": view.action?.category ?? "",
    "action.icon": view.action?.icon ?? "",
  });
  compare(diff, fields(before), fields(after), { newState: stateRenames });
  compareGuards(diff, base, before, current, after);
  diff.raw = diffRaw({ document: base.document, elements: before.model.raw }, before.view.raw, {
    document: current.document,
    elements: after.model.raw,
  });
  return diff;
}

function diffVariable(base: DiffSide, before: VariableEntry, current: DiffSide, after: VariableEntry): EntityDiff {
  const diff = entity("modified");
  const fields = ({ view }: VariableEntry) => ({
    description: view.description,
    forCatalog: view.forCatalog,
    forStatus: view.forStatus,
    updateAlways: view.updateAlways,
    "default.kind": view.default?.kind ?? "",
    "default.type": view.default?.type ?? "",
    "default.text": view.default?.text ?? "",
  });
  compare(diff, fields(before), fields(after));
  compareGuards(diff, base, before, current, after);
  diff.raw = diffRaw({ document: base.document, elements: before.model.raw }, before.view.raw, {
    document: current.document,
    elements: after.model.raw,
  });
  return diff;
}

const emptyDiff = (): WorkflowDiff => ({
  workflow: null,
  permissions: { added: [], deleted: [] },
  states: {},
  transitions: {},
  variables: {},
  edges: {},
  cells: {},
  deleted: { states: [], transitions: [], variables: [], edges: [], rows: [] },
});

/** Un fichier absent du dernier commit : tout est ajouté. */
function allAdded({ view }: DiffSide): WorkflowDiff {
  const every = <T>(keys: readonly string[], value: () => T) =>
    Object.fromEntries(keys.map((key) => [key, value()]));
  return {
    ...emptyDiff(),
    workflow: added(),
    permissions: { added: [...new Set(view.permissions)], deleted: [] },
    states: every(view.states.map(({ key }) => key), added),
    transitions: every(view.transitions.map(({ key }) => key), added),
    variables: every(view.variables.map(({ key }) => key), added),
    edges: every(view.edges.map(({ key }) => key), (): PresentKind => "added"),
  };
}

/**
 * Ce qui a changé depuis `base` (`null` : le fichier n'y était pas), ou `null` si
 * rien n'a changé. Les éléments sont appariés par leur identifiant : ni leur ordre
 * ni la mise en forme ne comptent.
 */
export function diffWorkflow(base: DiffSide | null, current: DiffSide): WorkflowDiff | null {
  if (!base) {
    return allAdded(current);
  }
  const renames = findRenames(base, current);
  const result = emptyDiff();

  diffStates(result, base, current, renames);
  diffTransitions(result, base, current, renames);
  diffVariables(result, base, current);
  diffEdges(result, base, current, renames);
  diffPermissions(result, base.view, current.view);
  diffProperties(result, base, current, renames);

  const changed =
    result.workflow !== null ||
    result.permissions.added.length > 0 ||
    result.permissions.deleted.length > 0 ||
    [result.states, result.transitions, result.variables, result.edges, result.cells].some(
      (record) => Object.keys(record).length > 0,
    ) ||
    Object.values(result.deleted).some((list) => list.length > 0);
  return changed ? result : null;
}

/** Les entités de `base`, sous leur clé courante. */
const underNewKeys = <T>(map: Map<string, T>, renames: ReadonlyMap<string, string>) =>
  new Map([...map].map(([key, value]) => [renames.get(key) ?? key, value]));

function diffStates(result: WorkflowDiff, base: DiffSide, current: DiffSide, { states }: Renames): void {
  const before = underNewKeys(entries(base.view.states, base.workflow.states), states);
  const after = entries(current.view.states, current.workflow.states);
  for (const [key, entry] of after) {
    const old = before.get(key);
    if (!old) {
      result.states[key] = added();
      continue;
    }
    const { diff, cells } = diffState(base, old, current, entry);
    if (old.view.id !== entry.view.id && states.get(old.view.key) === key) {
      diff.renamedFrom = old.view.id;
    }
    for (const cell of cells) {
      result.cells[cellKey(key, cell.permission)] = cell;
    }
    if (
      !isEmpty(diff) ||
      cells.length > 0 ||
      hiddenMaps(base.document, old.model) !== hiddenMaps(current.document, entry.model)
    ) {
      result.states[key] = diff;
    }
  }
  const present = new Set(after.keys());
  result.deleted.states = deletedAmong(base.view.states, ({ key }) => states.get(key) ?? key, present);
}

function diffTransitions(result: WorkflowDiff, base: DiffSide, current: DiffSide, renames: Renames): void {
  const before = underNewKeys(entries(base.view.transitions, base.workflow.transitions), renames.transitions);
  const after = entries(current.view.transitions, current.workflow.transitions);
  for (const [key, entry] of after) {
    const old = before.get(key);
    if (!old) {
      result.transitions[key] = added();
      continue;
    }
    const diff = diffTransition(base, old, current, entry, renames.states);
    if (old.view.id !== entry.view.id && renames.transitions.get(old.view.key) === key) {
      diff.renamedFrom = old.view.id;
    }
    if (!isEmpty(diff)) {
      result.transitions[key] = diff;
    }
  }
  const orphans = new Set(base.view.orphanTransitionKeys);
  result.deleted.transitions = deletedAmong(
    base.view.transitions,
    ({ key }) => renames.transitions.get(key) ?? key,
    new Set(after.keys()),
  ).map((deleted) => ({ ...deleted, orphan: orphans.has(deleted.item.key) }));
}

function diffVariables(result: WorkflowDiff, base: DiffSide, current: DiffSide): void {
  const before = entries(base.view.variables, base.workflow.variables);
  const after = entries(current.view.variables, current.workflow.variables);
  for (const [key, entry] of after) {
    const old = before.get(key);
    const diff = old ? diffVariable(base, old, current, entry) : added();
    if (!old || !isEmpty(diff)) {
      result.variables[key] = diff;
    }
  }
  result.deleted.variables = deletedAmong(base.view.variables, ({ key }) => key, new Set(after.keys()));
}

/**
 * Les flèches de `base` sous leur clé courante, calculée comme `listExits`. Une
 * sortie restée sur l'ancien identifiant le garde.
 */
function baseEdgeKeys(base: WorkflowView, current: WorkflowView, renames: Renames): string[] {
  const exits = new Set(current.edges.map(({ source, transitionId }) => JSON.stringify([source, transitionId])));
  return uniqueKeys(
    base.edges.map(({ source, transitionId }) => {
      const state = renames.states.get(source) ?? source;
      const stale = exits.has(JSON.stringify([state, transitionId]));
      const transition = stale ? transitionId : (renames.transitions.get(transitionId) ?? transitionId);
      return `${state}>${transition}`;
    }),
  );
}

/** Une flèche est modifiée si sa cible ou sa transition l'est. */
function diffEdges(result: WorkflowDiff, base: DiffSide, current: DiffSide, renames: Renames): void {
  const keys = baseEdgeKeys(base.view, current.view, renames);
  const before = new Map(base.view.edges.map((edge, index) => [keys[index]!, edge]));
  for (const edge of current.view.edges) {
    const old = before.get(edge.key);
    if (!old) {
      result.edges[edge.key] = "added";
      continue;
    }
    // Les clés de fantômes ne changent qu'avec le nom manquant.
    const target = renames.states.get(old.target) ?? old.target;
    if (
      target !== edge.target ||
      (old.transitionKey === null) !== (edge.transitionKey === null) ||
      (edge.transitionKey !== null && result.transitions[edge.transitionKey])
    ) {
      result.edges[edge.key] = "modified";
    }
  }

  const present = new Set(current.view.edges.map(({ key }) => key));
  const nodeRef = (key: string): NodeRef => {
    const ghost = base.view.ghosts.find((candidate) => candidate.key === key);
    if (ghost) {
      return { kind: "ghost", missing: ghost.missing, name: ghost.name };
    }
    const state = base.view.states.find((candidate) => candidate.key === key)!;
    return { kind: "state", key: renames.states.get(key) ?? key, id: state.id };
  };
  result.deleted.edges = base.view.edges.flatMap((edge, index) =>
    present.has(keys[index]!)
      ? []
      : [
          {
            key: keys[index]!,
            source: nodeRef(edge.source),
            target: nodeRef(edge.target),
            transitionId: edge.transitionId,
          },
        ],
  );
}

function diffPermissions(result: WorkflowDiff, base: WorkflowView, current: WorkflowView): void {
  const old = new Set(base.permissions);
  const now = new Set(current.permissions);
  result.permissions = {
    added: [...now].filter((name) => !old.has(name)),
    deleted: deletedAmong([...old], (name) => name, now).map(({ item, after }) => ({ item, after })),
  };
  const rows = (view: WorkflowView) => permissionRows(view).map(({ permission }) => permission);
  result.deleted.rows = deletedAmong(rows(base), (name) => name, new Set(rows(current))).map(
    ({ item, after }) => ({ item, after }),
  );
}

function diffProperties(result: WorkflowDiff, base: DiffSide, current: DiffSide, renames: Renames): void {
  const diff = entity("modified");
  const fields = ({ view }: DiffSide) => ({
    id: view.id,
    title: view.title,
    description: view.description,
    stateVariable: view.stateVariable,
    initialState: view.initialState,
    managerBypass: view.managerBypass,
  });
  compare(diff, fields(base), fields(current), { initialState: renames.states });
  diff.raw = diffRaw({ document: base.document, elements: base.workflow.raw }, base.view.raw, {
    document: current.document,
    elements: current.workflow.raw,
  });
  // Le panneau du workflow porte aussi ses permissions gérées et ses variables.
  if (
    !isEmpty(diff) ||
    result.permissions.added.length > 0 ||
    result.permissions.deleted.length > 0 ||
    Object.keys(result.variables).length > 0 ||
    result.deleted.variables.length > 0
  ) {
    result.workflow = diff;
  }
}
