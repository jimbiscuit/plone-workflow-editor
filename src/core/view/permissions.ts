// Reading of the permissions of a view, clipboard and pastes. Pure: the webview
// uses it for the matrix, the panels and the menus.

import type { CellRef, CellValue, MapValue } from "../edit/permissions";
import type { Operation } from "../edit/operations";
import { fold } from "./text";
import type { StateView, WorkflowView } from "./workflowView";

export type { CellRef, CellValue, MapValue };

/** What was copied. Serializable: the extension shares it between editors. */
export type PermissionClipboard =
  | {
      kind: "state";
      sourceId: string;
      maps: { permission: string; value: MapValue }[];
      /** Permissions managed by the source workflow. */
      declared: string[];
    }
  /** Also the copy of a single cell. `null`: no map. */
  | { kind: "permission"; sourceId: string; permission: string; value: MapValue | null }
  /** `permissions`: those where the source has the role. */
  | { kind: "role"; sourceId: string; role: string; permissions: string[] }
  /** A rectangle of the matrix, row by row. */
  | { kind: "cells"; values: (MapValue | null)[][] };

export type PasteOperation = Extract<Operation, { type: "setPermissionMaps" | "changePermissionMaps" }>;

export interface PermissionRow {
  permission: string;
  declared: boolean;
}

/** The managed permissions, then those that are only mapped. */
export function permissionRows(view: WorkflowView): PermissionRow[] {
  const declared = new Set(view.permissions);
  const mapped = view.states.flatMap((state) => state.permissionMaps.map(({ name }) => name));
  return [
    ...[...declared].map((permission) => ({ permission, declared: true })),
    ...[...new Set(mapped.filter((name) => !declared.has(name)))].map((permission) => ({
      permission,
      declared: false,
    })),
  ];
}

/** The matrix filters, as typed. */
export interface MatrixFilter {
  permissions: string;
  states: string;
}

export const NO_FILTER: MatrixFilter = { permissions: "", states: "" };

/**
 * What a filter keeps: the texts of which a field contains one of the terms,
 * separated by commas, ignoring case and accents. `null` if there is no term.
 */
export function textFilter(text: string): ((...fields: string[]) => boolean) | null {
  const terms = text
    .split(",")
    .map((term) => fold(term.trim()))
    .filter(Boolean);
  return terms.length === 0
    ? null
    : (...fields) => fields.some((field) => terms.some((term) => fold(field).includes(term)));
}

/** The rows and columns the matrix shows. */
export interface MatrixAxes {
  rows: PermissionRow[];
  stateKeys: string[];
}

export function matrixAxes(view: WorkflowView, filter: MatrixFilter): MatrixAxes {
  const permission = textFilter(filter.permissions);
  const state = textFilter(filter.states);
  const rows = permissionRows(view);
  return {
    rows: permission ? rows.filter((row) => permission(row.permission)) : rows,
    stateKeys: view.states.filter(({ key, title }) => !state || state(key, title)).map(({ key }) => key),
  };
}

const unique = (values: readonly string[]) => [...new Set(values)];

const stateOf = (view: WorkflowView, key: string): StateView | undefined =>
  view.states.find((state) => state.key === key);

/** The rows of a state: an undeclared permission only appears if the state maps it. */
export function stateRows(view: WorkflowView, key: string): PermissionRow[] {
  const mapped = new Set(stateOf(view, key)?.permissionMaps.map(({ name }) => name));
  return permissionRows(view).filter(({ permission, declared }) => declared || mapped.has(permission));
}

/** The first map of the permission, or `null`. Duplicate roles are only given once. */
export function cellValue(state: StateView, permission: string): MapValue | null {
  const map = state.permissionMaps.find(({ name }) => name === permission);
  return map ? { acquired: map.acquired, roles: unique(map.roles) } : null;
}

/** The roles the file refers to, in maps and guards. */
export function knownRoles(view: WorkflowView): string[] {
  const guards = [...view.transitions, ...view.variables].flatMap(({ guard }) => guard?.roles ?? []);
  const maps = view.states.flatMap((state) => state.permissionMaps.flatMap(({ roles }) => roles));
  return unique([...maps, ...guards].filter(Boolean)).sort();
}

export const stateRoles = (state: StateView): string[] =>
  unique(state.permissionMaps.flatMap(({ roles }) => roles)).sort();

export function copyState(view: WorkflowView, key: string): PermissionClipboard | null {
  const state = stateOf(view, key);
  if (!state) {
    return null;
  }
  return {
    kind: "state",
    sourceId: state.id,
    maps: unique(state.permissionMaps.map(({ name }) => name)).map((permission) => ({
      permission,
      value: cellValue(state, permission)!,
    })),
    declared: unique(view.permissions),
  };
}

export function copyPermission(view: WorkflowView, key: string, permission: string): PermissionClipboard | null {
  const state = stateOf(view, key);
  return state
    ? { kind: "permission", sourceId: state.id, permission, value: cellValue(state, permission) }
    : null;
}

export function copyRole(view: WorkflowView, key: string, role: string): PermissionClipboard | null {
  const state = stateOf(view, key);
  if (!state) {
    return null;
  }
  const permissions = unique(
    state.permissionMaps.filter(({ roles }) => roles.includes(role)).map(({ name }) => name),
  );
  return permissions.length > 0 ? { kind: "role", sourceId: state.id, role, permissions } : null;
}

/** A rectangular selection of the matrix. */
export interface CellRange {
  permissions: string[];
  stateKeys: string[];
}

export function copyCells(view: WorkflowView, { permissions, stateKeys }: CellRange): PermissionClipboard | null {
  const states = stateKeys.map((key) => stateOf(view, key));
  if (permissions.length === 0 || states.length === 0 || states.some((state) => !state)) {
    return null;
  }
  if (permissions.length === 1 && states.length === 1) {
    return copyPermission(view, stateKeys[0]!, permissions[0]!);
  }
  return {
    kind: "cells",
    values: permissions.map((permission) => states.map((state) => cellValue(state!, permission))),
  };
}

/**
 * The rectangle between two cells, in matrix order, or `null` if one of them is
 * no longer there. It only covers the shown axes: nothing hidden is copied or
 * modified.
 */
export function rangeBetween(axes: MatrixAxes, anchor: CellRef, focus: CellRef): CellRange | null {
  const between = (all: string[], a: string, b: string): string[] | null => {
    const from = all.indexOf(a);
    const to = all.indexOf(b);
    return from === -1 || to === -1 ? null : all.slice(Math.min(from, to), Math.max(from, to) + 1);
  };
  const permissions = between(
    axes.rows.map(({ permission }) => permission),
    anchor.permission,
    focus.permission,
  );
  const stateKeys = between(axes.stateKeys, anchor.stateKey, focus.stateKey);
  return permissions && stateKeys && { permissions, stateKeys };
}

export const cellsOf = ({ permissions, stateKeys }: CellRange): CellRef[] =>
  stateKeys.flatMap((stateKey) => permissions.map((permission) => ({ stateKey, permission })));

/** Ctrl+V on the matrix: copied cells, into the selection. */
export function pasteOnRange(
  clipboard: PermissionClipboard,
  range: CellRange,
): { operation: PasteOperation } | { error: string } {
  const set = (value: (row: number, column: number) => MapValue | null) => ({
    operation: {
      type: "setPermissionMaps" as const,
      cells: range.stateKeys.flatMap((stateKey, column) =>
        range.permissions.map((permission, row) => ({ stateKey, permission, value: value(row, column) })),
      ),
    },
  });
  if (clipboard.kind === "permission") {
    return set(() => clipboard.value);
  }
  if (clipboard.kind !== "cells") {
    return {
      error:
        clipboard.kind === "state"
          ? "The clipboard holds a whole state: paste it using the menu of a state header."
          : "The clipboard holds a role: add or remove it using the menu or the panel of a state.",
    };
  }
  const rows = clipboard.values.length;
  const columns = clipboard.values[0]!.length;
  if (rows !== range.permissions.length || columns !== range.stateKeys.length) {
    return {
      error: `The copied range is ${rows} × ${columns} cells (rows × columns): select a range of the same size.`,
    };
  }
  return set((row, column) => clipboard.values[row]![column]!);
}

export interface PasteAction {
  label: string;
  operation: PasteOperation;
}

/** What the clipboard allows pasting onto whole states. */
export function pasteActions(
  view: WorkflowView,
  clipboard: PermissionClipboard | null,
  targets: readonly string[],
): PasteAction[] {
  const states = targets.flatMap((key) => stateOf(view, key) ?? []);
  if (!clipboard || states.length === 0) {
    return [];
  }
  const where = states.length > 1 ? ` onto ${states.length} states` : "";
  switch (clipboard.kind) {
    case "state":
      return [
        {
          label: `Paste the permissions of “${clipboard.sourceId}”${where}`,
          operation: { type: "setPermissionMaps", cells: states.flatMap((state) => replaced(view, state, clipboard)) },
        },
      ];
    case "permission":
      return [
        {
          label: `Paste “${clipboard.permission}” from “${clipboard.sourceId}”${where}`,
          operation: {
            type: "setPermissionMaps",
            cells: states.map(({ key }) => ({
              stateKey: key,
              permission: clipboard.permission,
              value: clipboard.value,
            })),
          },
        },
      ];
    case "role": {
      const cells = cellsOf({ permissions: clipboard.permissions, stateKeys: states.map(({ key }) => key) });
      const like = `as in “${clipboard.sourceId}”${where}`;
      return [
        {
          label: `Add role “${clipboard.role}” ${like}`,
          operation: { type: "changePermissionMaps", cells, addRoles: [clipboard.role] },
        },
        {
          label: `Remove role “${clipboard.role}” ${like}`,
          operation: { type: "changePermissionMaps", cells, removeRoles: [clipboard.role] },
        },
      ];
    }
    case "cells":
      return [];
  }
}

/** The cells to write so that the state has the maps of the copied state. */
function replaced(
  view: WorkflowView,
  state: StateView,
  { maps, declared }: Extract<PermissionClipboard, { kind: "state" }>,
): CellValue[] {
  const copied = new Set(maps.map(({ permission }) => permission));
  const managed = new Set(view.permissions);
  const handled = new Set(declared);
  const dropped = unique(state.permissionMaps.map(({ name }) => name)).filter(
    // Between two workflows, the permissions the source does not manage are kept.
    (name) => !copied.has(name) && !(managed.has(name) && !handled.has(name)),
  );
  return [
    ...maps.map(({ permission, value }) => ({ stateKey: state.key, permission, value })),
    ...dropped.map((permission) => ({ stateKey: state.key, permission, value: null })),
  ];
}
