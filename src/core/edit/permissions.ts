// Editing of permission-maps and managed permissions.
//
// All edits are computed on the original document, without re-reading it between
// two cells: a paste can touch hundreds of them. So that they do not overlap,
// insertions made at the same place are grouped, and none is anchored “after” a
// deleted element.

import type { PermissionMap, State, Workflow } from "../model/dcworkflow";
import { stateKeys } from "../view/workflowView";
import { type Element, usualIndent, type XmlDocument } from "../xml/tree";
import { type InsertPosition, insertChild, removeElement, type TextEdit } from "./primitives";
import { elementXml, fail, keepComments, list, rootPosition, stateAt, writeFlag } from "./shared";

export interface MapValue {
  acquired: boolean;
  roles: string[];
}

export interface CellRef {
  stateKey: string;
  permission: string;
}

/** Wanted content of a cell; `null`: no `<permission-map>`. */
export interface CellValue extends CellRef {
  value: MapValue | null;
}

/** Relative change: computed on the current text, it overwrites nothing else. */
export interface CellPatch {
  acquired?: boolean;
  addRoles?: string[];
  removeRoles?: string[];
}

export interface CellPlan {
  edits: TextEdit[];
  /** What was not written, to be reported to the user. */
  notice?: string;
}

/**
 * Without a map, DCWorkflow acquires the permission without giving it any role: a
 * map created with this value changes nothing to the behavior.
 */
const MISSING: MapValue = { acquired: true, roles: [] };

const unique = (roles: readonly string[]) => [...new Set(roles.map((role) => role.trim()).filter(Boolean))];

/** Neither the order nor the duplicates of the roles count. */
export function sameValue(a: MapValue | null, b: MapValue | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  const roles = new Set(a.roles);
  const others = new Set(b.roles);
  return a.acquired === b.acquired && roles.size === others.size && [...roles].every((role) => others.has(role));
}

/** The roles of a map after the change: those staying in place, then the new ones. */
interface RoleChange {
  /** Ranks of the kept `<permission-role>` elements. */
  keep: Set<number>;
  added: string[];
}

interface Insertion {
  position: InsertPosition;
  xml: string;
}

/** A single `insertChild` per anchor: two insertions at the same point could overlap. */
function insertAll(document: XmlDocument, parent: Element, insertions: readonly Insertion[]): TextEdit[] {
  const groups: { position: InsertPosition; fragments: string[] }[] = [];
  const anchorOf = (position: InsertPosition) =>
    typeof position === "string"
      ? position
      : "before" in position
        ? `before ${position.before.start}`
        : `after ${position.after.start}`;
  const byAnchor = new Map<string, (typeof groups)[number]>();
  for (const { position, xml } of insertions) {
    const anchor = anchorOf(position);
    let group = byAnchor.get(anchor);
    if (!group) {
      group = { position, fragments: [] };
      byAnchor.set(anchor, group);
      groups.push(group);
    }
    group.fragments.push(xml);
  }
  return groups.flatMap(({ position, fragments }) => insertChild(document, parent, fragments.join("\n"), position));
}

const isSorted = (values: readonly string[]) => values.every((value, at) => at === 0 || values[at - 1]! <= value);

function writeRoles(document: XmlDocument, map: PermissionMap, { keep, added }: RoleChange): TextEdit[] {
  const { roles } = map;
  const removed = roles.filter((_, at) => !keep.has(at));
  const kept = roles.filter((_, at) => keep.has(at));
  const edits = removed.flatMap(({ source }) => {
    keepComments(document, source);
    return removeElement(document, source);
  });

  // In a sorted list, a role takes its place; otherwise it goes at the end.
  const sorted = isSorted(roles.map(({ value }) => value));
  const last = kept.at(-1);
  const ordered = last && sorted ? [...added].sort() : added;
  const insertions = ordered.map((role): Insertion => {
    const next = sorted ? kept.find(({ value }) => value > role) : undefined;
    const position: InsertPosition = next
      ? { before: next.source }
      : last
        ? { after: last.source }
        : // All roles are removed: the new ones take their place.
          removed[0]
          ? { before: removed[0].source }
          : "last";
    return { position, xml: elementXml("permission-role", [], role) };
  });
  return [...edits, ...insertAll(document, map.source, insertions)];
}

function mapXml(document: XmlDocument, permission: string, { acquired, roles }: MapValue): string {
  const step = usualIndent(document, "permission-map", "permission-role");
  const open = elementXml("permission-map", [
    ["name", permission],
    ["acquired", acquired ? "True" : "False"],
  ]).replace(/\/>$/, ">");
  return [open, ...roles.map((role) => step + elementXml("permission-role", [], role)), "</permission-map>"].join("\n");
}

/**
 * Place of a new map, based on the order of the `<permission>` elements: after
 * the previous one, otherwise before the next one.
 */
function mapPosition(
  state: State,
  surviving: readonly PermissionMap[],
  order: readonly string[],
  permission: string,
): InsertPosition {
  const rank = order.indexOf(permission);
  const mapOf = (name: string) => surviving.find((map) => map.name === name)?.source;
  for (let at = rank - 1; at >= 0; at--) {
    const found = mapOf(order[at]!);
    if (found) {
      return { after: found };
    }
  }
  for (let at = rank + 1; at < order.length; at++) {
    const found = mapOf(order[at]!);
    if (found) {
      return { before: found };
    }
  }
  const lastMap = surviving.at(-1)?.source;
  if (lastMap) {
    return { after: lastMap };
  }
  // All maps are removed: the new one takes their place.
  const removed = state.permissionMaps[0]?.source;
  if (removed) {
    return { before: removed };
  }
  const header = state.source.children.filter(({ name }) => name === "exit-transition" || name === "description").at(-1);
  return header ? { after: header } : "last";
}

/** The cells of a state to change. `wanted` receives the current map, or `undefined`. */
interface Change {
  permission: string;
  wanted: (current: PermissionMap | undefined) => { value: MapValue; roles: RoleChange | null } | null;
}

/** `order`: the declared permissions, in the order in which to place new maps. */
function editState(
  document: XmlDocument,
  state: State,
  changes: readonly Change[],
  order: readonly string[],
  skipped: Set<string>,
): TextEdit[] {
  const edits: TextEdit[] = [];
  const removed = new Set<PermissionMap>();
  const created: { permission: string; value: MapValue }[] = [];

  for (const { permission, wanted } of changes) {
    const [current, ...others] = state.permissionMaps.filter((map) => map.name === permission);
    const target = wanted(current);
    const before = current ? { acquired: current.acquired, roles: current.roles.map(({ value }) => value) } : null;
    if (sameValue(before, target?.value ?? null)) {
      continue;
    }
    if (others.length > 0) {
      fail(`State “${state.id}” has several permission-maps for “${permission}”: edit them in the XML.`);
    }
    if (!current) {
      if (!order.includes(permission)) {
        skipped.add(permission);
        continue;
      }
      created.push({ permission, value: target!.value });
    } else if (!target) {
      keepComments(document, current.source);
      removed.add(current);
      edits.push(...removeElement(document, current.source));
    } else {
      edits.push(...writeFlag(current.source, "acquired", target.value.acquired));
      if (target.roles) {
        edits.push(...writeRoles(document, current, target.roles));
      }
    }
  }

  const surviving = state.permissionMaps.filter((map) => !removed.has(map));
  const insertions = created
    .sort((a, b) => order.indexOf(a.permission) - order.indexOf(b.permission))
    .map(({ permission, value }) => ({
      position: mapPosition(state, surviving, order, permission),
      xml: mapXml(document, permission, value),
    }));
  return [...edits, ...insertAll(document, state.source, insertions)];
}

function editCells(
  document: XmlDocument,
  workflow: Workflow,
  cells: readonly (CellRef & Pick<Change, "wanted">)[],
): CellPlan {
  const byState = new Map<string, Map<string, Change>>();
  for (const { stateKey, permission, wanted } of cells) {
    const changes = byState.get(stateKey) ?? new Map<string, Change>();
    byState.set(stateKey, changes);
    // For a repeated cell, the last value wins.
    changes.set(permission, { permission, wanted });
  }

  const order = [...new Set(workflow.permissions.map(({ value }) => value))];
  const skipped = new Set<string>();
  const edits = [...byState].flatMap(([key, changes]) =>
    editState(document, stateAt(workflow, key), [...changes.values()], order, skipped),
  );
  const notice =
    skipped.size > 0
      ? `No permission-map was created for undeclared permissions: ${list([...skipped])}.`
      : undefined;
  return { edits, notice };
}

export function setPermissionMaps(document: XmlDocument, workflow: Workflow, cells: readonly CellValue[]): CellPlan {
  return editCells(
    document,
    workflow,
    cells.map(({ stateKey, permission, value }) => ({
      stateKey,
      permission,
      wanted: (current) => {
        if (value === null) {
          return null;
        }
        const roles = unique(value.roles);
        const keep = new Set<number>();
        const found = new Set<string>();
        current?.roles.forEach((role, at) => {
          if (roles.includes(role.value) && !found.has(role.value)) {
            keep.add(at);
            found.add(role.value);
          }
        });
        return {
          value: { acquired: value.acquired, roles },
          roles: { keep, added: roles.filter((role) => !found.has(role)) },
        };
      },
    })),
  );
}

export function changePermissionMaps(
  document: XmlDocument,
  workflow: Workflow,
  cells: readonly CellRef[],
  patch: CellPatch,
): CellPlan {
  const added = unique(patch.addRoles ?? []);
  const dropped = new Set(unique(patch.removeRoles ?? []));
  return editCells(
    document,
    workflow,
    cells.map(({ stateKey, permission }) => ({
      stateKey,
      permission,
      wanted: (current) => {
        if (!current) {
          return added.length > 0 || patch.acquired !== undefined
            ? { value: { acquired: patch.acquired ?? MISSING.acquired, roles: added }, roles: null }
            : null;
        }
        const acquired = patch.acquired ?? current.acquired;
        const keep = new Set(current.roles.flatMap(({ value }, at) => (dropped.has(value) ? [] : [at])));
        const present = new Set(current.roles.filter((_, at) => keep.has(at)).map(({ value }) => value));
        const fresh = added.filter((role) => !present.has(role));
        return {
          value: { acquired, roles: [...present, ...fresh] },
          // With no role added or removed, the roles are not touched.
          roles: fresh.length > 0 || keep.size < current.roles.length ? { keep, added: fresh } : null,
        };
      },
    })),
  );
}

// Managed permissions

const declarations = (workflow: Workflow, name: string) => workflow.permissions.filter(({ value }) => value === name);

/** Error message for a permission to add, or `undefined` if it is valid. */
export function permissionError(workflow: Workflow, name: string): string | undefined {
  if (name.trim() === "") {
    return "Empty permission name.";
  }
  return declarations(workflow, name.trim()).length > 0 ? `“${name.trim()}” is already declared.` : undefined;
}

/** Keys of the states without a map for this permission. */
export function statesLacking(workflow: Workflow, permission: string): string[] {
  const keys = stateKeys(workflow);
  return keys.filter((_, at) => !workflow.states[at]!.permissionMaps.some(({ name }) => name === permission));
}

export function addPermission(document: XmlDocument, workflow: Workflow, name: string, createMaps: boolean): TextEdit[] {
  const error = permissionError(workflow, name);
  if (error) {
    fail(error);
  }
  const permission = name.trim();
  const declaration = insertChild(
    document,
    workflow.source,
    elementXml("permission", [], permission),
    rootPosition(workflow.source, "permission"),
  );
  if (!createMaps) {
    return declaration;
  }
  const order = [...workflow.permissions.map(({ value }) => value), permission];
  const lacking = new Set(statesLacking(workflow, permission));
  const maps = stateKeys(workflow).flatMap((key, at) =>
    lacking.has(key)
      ? editState(
          document,
          workflow.states[at]!,
          [{ permission, wanted: () => ({ value: MISSING, roles: null }) }],
          order,
          new Set(),
        )
      : [],
  );
  return [...declaration, ...maps];
}

/** Text of the confirmation for removing a permission. */
export function removalImpact(workflow: Workflow, name: string): string {
  if (declarations(workflow, name).length > 1) {
    return "It is declared several times: only the last declaration will be removed, and the permission-maps are kept.";
  }
  const mapped = workflow.states
    .filter((state) => state.permissionMaps.some((map) => map.name === name))
    .map(({ id }) => id);
  const citing = (entities: Workflow["transitions"] | Workflow["variables"]) =>
    entities.filter(({ guard }) => guard?.permissions.some(({ value }) => value === name)).map(({ id }) => id);
  const guards = [
    ["transitions", citing(workflow.transitions)] as const,
    ["variables", citing(workflow.variables)] as const,
  ].filter(([, ids]) => ids.length > 0);
  return [
    mapped.length > 0
      ? `States that have a permission-map for it: ${list(mapped)}.`
      : "No state has a permission-map for it.",
    ...guards.map(([kind, ids]) => `Guards referring to it, kept (${kind}): ${list(ids)}.`),
  ].join("\n");
}

/** True if removing the permission raises the question of its maps. */
export const hasRemovableMaps = (workflow: Workflow, name: string): boolean =>
  declarations(workflow, name).length === 1 &&
  workflow.states.some((state) => state.permissionMaps.some((map) => map.name === name));

export function removePermission(
  document: XmlDocument,
  workflow: Workflow,
  name: string,
  removeMaps: boolean,
): TextEdit[] {
  const found = declarations(workflow, name);
  const declaration = found.at(-1)?.source;
  if (!declaration) {
    return fail(`Permission “${name}” is no longer declared.`);
  }
  keepComments(document, declaration);
  const edits = removeElement(document, declaration);
  // Another declaration remains: the maps are still justified.
  if (!removeMaps || found.length > 1) {
    return edits;
  }
  for (const state of workflow.states) {
    for (const map of state.permissionMaps) {
      if (map.name === name) {
        keepComments(document, map.source);
        edits.push(...removeElement(document, map.source));
      }
    }
  }
  return edits;
}
