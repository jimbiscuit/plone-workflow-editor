// Deleted elements, put back for display only. For a moment, a diff may come
// with a newer view: whatever exists in that view is left out.

import type { MapValue } from "../edit/permissions";
import { cellValue } from "../view/permissions";
import type { StateView, WorkflowView } from "../view/workflowView";
import { groupByWorkflow, type TypeView, type WorkflowGroup, type WorkflowsView } from "../view/workflowsView";
import { type CellDiff, cellKey, type Deleted, type NodeRef, type WorkflowDiff, type WorkflowsDiff } from "./types";

export type Shown<T> = { deleted: false; key: string } | { deleted: true; key: string; item: T };

/**
 * The present keys, with each deleted element after the neighbor it followed.
 * Without a known neighbor, it comes first.
 */
export function interleave<T>(
  present: readonly string[],
  deleted: readonly Deleted<T>[],
  keyOf: (item: T) => string,
): Shown<T>[] {
  const here = new Set(present);
  const following = new Map<string | null, Shown<T>[]>();
  for (const { item, after } of deleted) {
    const key = keyOf(item);
    if (here.has(key)) {
      continue;
    }
    const at = after !== null && here.has(after) ? after : null;
    following.set(at, [...(following.get(at) ?? []), { deleted: true, key, item }]);
  }
  // Only after the first occurrence of a repeated key.
  const take = (key: string | null): Shown<T>[] => {
    const found = following.get(key) ?? [];
    following.delete(key);
    return found;
  };
  return [...take(null), ...present.flatMap((key): Shown<T>[] => [{ deleted: false, key }, ...take(key)])];
}

/** A permission on one line. */
export const describeMap = (value: MapValue | null): string =>
  value === null
    ? "no map"
    : [value.acquired && "acquired", value.roles.join(", ")].filter(Boolean).join(" · ") || "no role";

export const removedRoles = (before: MapValue | null, now: MapValue | null): string[] =>
  (before?.roles ?? []).filter((role) => !now?.roles.includes(role));

export function roleChange(
  cell: CellDiff | undefined,
  now: MapValue | null,
  role: string,
): "added" | "deleted" | undefined {
  if (!cell) {
    return undefined;
  }
  const had = cell.before?.roles.includes(role) ?? false;
  const has = now?.roles.includes(role) ?? false;
  return had === has ? undefined : has ? "added" : "deleted";
}

/** Without a map, the permission is acquired. */
export const acquiredChanged = (cell: CellDiff | undefined, now: MapValue | null): boolean =>
  cell !== undefined && (cell.before?.acquired ?? true) !== (now?.acquired ?? true);

/**
 * The rows of a state, along with those that disappeared: a permission that is
 * no longer managed, or that only this state mapped.
 */
export function shownStateRows(
  rows: readonly string[],
  diff: WorkflowDiff | null,
  stateKey: string,
): Shown<string>[] {
  const unmanaged = new Set(diff?.permissions.deleted.map(({ item }) => item));
  const deleted = (diff?.deleted.rows ?? []).filter(
    ({ item }) => unmanaged.has(item) || diff!.cells[cellKey(stateKey, item)] !== undefined,
  );
  return interleave(rows, deleted, (permission) => permission);
}

/** The committed map of a cell whose row disappeared, including that of a deleted state. */
export function formerValue(
  diff: WorkflowDiff,
  column: Shown<StateView>,
  permission: string,
): MapValue | null {
  return column.deleted
    ? cellValue(column.item, permission)
    : (diff.cells[cellKey(column.key, permission)]?.before ?? null);
}

export interface OverlayNode {
  /** Distinct from every key of the view. */
  id: string;
  /** Key the node had: its position may have been stored. */
  key: string;
  kind: "state" | "ghost";
  name: string;
}

export interface OverlayEdge {
  id: string;
  /** Key the arrow had: its offset may have been stored. */
  key: string;
  source: string;
  target: string;
  transitionId: string;
  /** False if the transition still exists: only the arrow is deleted. */
  transitionDeleted: boolean;
}

/** What the graph adds to the view to show deletions. */
export interface GraphOverlay {
  /** Ghosts of the view whose state or transition has just been deleted. */
  deletedGhosts: Set<string>;
  nodes: OverlayNode[];
  edges: OverlayEdge[];
}

export function graphOverlay(view: WorkflowView, diff: WorkflowDiff | null): GraphOverlay {
  const overlay: GraphOverlay = { deletedGhosts: new Set(), nodes: [], edges: [] };
  if (!diff) {
    return overlay;
  }
  const taken = new Set([...view.states, ...view.ghosts].map(({ key }) => key));
  const states = new Set(view.states.map(({ key }) => key));
  const freeId = (key: string) => {
    let id = `-${key}`;
    while (taken.has(id)) {
      id = `-${id}`;
    }
    taken.add(id);
    return id;
  };
  const ghostOf = (missing: "state" | "transition", name: string) =>
    view.ghosts.find((ghost) => ghost.missing === missing && ghost.name === name);

  /** Committed key of a deleted state → node that shows it. */
  const shown = new Map<string, string>();
  for (const { key, item } of diff.deleted.states) {
    if (states.has(key)) {
      continue;
    }
    const ghost = ghostOf("state", item.id);
    if (ghost) {
      overlay.deletedGhosts.add(ghost.key);
      shown.set(key, ghost.key);
    } else {
      const id = freeId(key);
      overlay.nodes.push({ id, key, kind: "state", name: item.id });
      shown.set(key, id);
    }
  }

  const transitions = new Set(view.transitions.map(({ id }) => id));
  const removed = new Set(diff.deleted.transitions.map(({ item }) => item.id).filter((id) => !transitions.has(id)));
  for (const name of removed) {
    const ghost = ghostOf("transition", name);
    if (ghost) {
      overlay.deletedGhosts.add(ghost.key);
    }
  }

  /** Targets missing at the commit that are no longer missing in the view. */
  const formerGhosts = new Map<string, string>();
  const resolve = (ref: NodeRef): string | undefined => {
    if (ref.kind === "state") {
      return states.has(ref.key) ? ref.key : shown.get(ref.key);
    }
    const ghost = ghostOf(ref.missing, ref.name);
    if (ghost) {
      return ghost.key;
    }
    const identity = `${ref.missing}:${ref.name}`;
    let id = formerGhosts.get(identity);
    if (!id) {
      const key = `?${identity}`;
      id = freeId(key);
      overlay.nodes.push({ id, key, kind: "ghost", name: ref.name });
      formerGhosts.set(identity, id);
    }
    return id;
  };

  const edges = new Set(view.edges.map(({ key }) => key));
  for (const edge of diff.deleted.edges) {
    if (edges.has(edge.key)) {
      continue;
    }
    // Source first: an arrow without a source does not create a target.
    const source = resolve(edge.source);
    const target = source === undefined ? undefined : resolve(edge.target);
    if (source === undefined || target === undefined) {
      continue;
    }
    overlay.edges.push({
      id: `-${edge.key}`,
      key: edge.key,
      source,
      target,
      transitionId: edge.transitionId,
      transitionDeleted: removed.has(edge.transitionId),
    });
  }
  return overlay;
}

export interface ShownGroup extends WorkflowGroup {
  /** The file no longer references the workflow. */
  deleted: boolean;
  removed: TypeView[];
}

export interface ShownGroups {
  workflows: ShownGroup[];
  unbound: { types: TypeView[]; removed: TypeView[] };
  several: { types: TypeView[]; removed: TypeView[] };
  defaultWorkflow: string | null;
  /** The workflow that was the default one, if it no longer is. */
  formerDefault: string | null;
}

/** The groups of the view, with deleted types and blocks at their former place. */
export function mergeWorkflowGroups(view: WorkflowsView, diff: WorkflowsDiff | null): ShownGroups {
  const groups = groupByWorkflow(view);
  const present = new Set(view.types.map(({ key }) => key));
  const removed = diff?.deletedTypes.filter(({ key }) => !present.has(key)) ?? [];
  const cited = new Set(groups.workflows.map(({ workflowId }) => workflowId));
  const gone = new Set(
    [
      ...(diff?.deletedDeclarations ?? []),
      ...removed.flatMap(({ workflows }) => (workflows.length === 1 ? workflows : [])),
    ].filter((workflowId) => workflowId !== "" && !cited.has(workflowId)),
  );
  const removedFrom = (workflowId: string) =>
    removed.filter(({ workflows }) => workflows.length === 1 && workflows[0] === workflowId);

  const workflows: ShownGroup[] = [
    ...groups.workflows.map((group) => ({ ...group, deleted: false, removed: removedFrom(group.workflowId) })),
    ...[...gone].map((workflowId) => ({
      workflowId,
      declared: false,
      types: [],
      deleted: true,
      removed: removedFrom(workflowId),
    })),
  ].sort((a, b) => a.workflowId.localeCompare(b.workflowId));

  const before = diff?.defaultChain?.before?.workflows;
  const formerDefault = before?.length === 1 && before[0] !== groups.defaultWorkflow ? before[0]! : null;
  return {
    workflows,
    unbound: { types: groups.unbound, removed: removed.filter((type) => type.workflows.length === 0) },
    several: { types: groups.several, removed: removed.filter((type) => type.workflows.length > 1) },
    defaultWorkflow: groups.defaultWorkflow,
    formerDefault,
  };
}
