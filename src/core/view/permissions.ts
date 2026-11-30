// Lecture des permissions d'une vue, presse-papiers et collages. Pur : la webview
// s'en sert pour la matrice, les panneaux et les menus.

import type { CellRef, CellValue, MapValue } from "../edit/permissions";
import type { Operation } from "../edit/operations";
import { fold } from "./text";
import type { StateView, WorkflowView } from "./workflowView";

export type { CellRef, CellValue, MapValue };

/** Ce qui a été copié. Sérialisable : l'extension le partage entre les éditeurs. */
export type PermissionClipboard =
  | {
      kind: "state";
      sourceId: string;
      maps: { permission: string; value: MapValue }[];
      /** Permissions gérées par le workflow source. */
      declared: string[];
    }
  /** Aussi la copie d'une seule case. `null` : pas de map. */
  | { kind: "permission"; sourceId: string; permission: string; value: MapValue | null }
  /** `permissions` : celles où la source a le rôle. */
  | { kind: "role"; sourceId: string; role: string; permissions: string[] }
  /** Un rectangle de la matrice, ligne par ligne. */
  | { kind: "cells"; values: (MapValue | null)[][] };

export type PasteOperation = Extract<Operation, { type: "setPermissionMaps" | "changePermissionMaps" }>;

export interface PermissionRow {
  permission: string;
  declared: boolean;
}

/** Les permissions gérées, puis celles qui ne sont que mappées. */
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

/** Les filtres de la matrice, tels que saisis. */
export interface MatrixFilter {
  permissions: string;
  states: string;
}

export const NO_FILTER: MatrixFilter = { permissions: "", states: "" };

/**
 * Ce qu'un filtre retient : les textes dont un champ contient un des termes,
 * séparés par des virgules, sans casse ni accents. `null` s'il n'y a aucun terme.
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

/** Les lignes et les colonnes que montre la matrice. */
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

/** Les lignes d'un état : une permission non déclarée n'y figure que s'il la mappe. */
export function stateRows(view: WorkflowView, key: string): PermissionRow[] {
  const mapped = new Set(stateOf(view, key)?.permissionMaps.map(({ name }) => name));
  return permissionRows(view).filter(({ permission, declared }) => declared || mapped.has(permission));
}

/** La première map de la permission, ou `null`. Les rôles en double ne sont donnés qu'une fois. */
export function cellValue(state: StateView, permission: string): MapValue | null {
  const map = state.permissionMaps.find(({ name }) => name === permission);
  return map ? { acquired: map.acquired, roles: unique(map.roles) } : null;
}

/** Les rôles que le fichier cite, dans les maps et les guards. */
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

/** Une sélection rectangulaire de la matrice. */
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
 * Le rectangle entre deux cases, dans l'ordre de la matrice, ou `null` si l'une
 * d'elles n'y est plus. Il ne couvre que les axes montrés : rien de masqué n'est
 * copié ni modifié.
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

/** Ctrl+V sur la matrice : des cases copiées, vers la sélection. */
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
          ? "Le presse-papiers contient un état entier : collez-le par le menu de l'en-tête d'un état."
          : "Le presse-papiers contient un rôle : ajoutez-le ou retirez-le par le menu ou le panneau d'un état.",
    };
  }
  const rows = clipboard.values.length;
  const columns = clipboard.values[0]!.length;
  if (rows !== range.permissions.length || columns !== range.stateKeys.length) {
    return {
      error: `La plage copiée fait ${rows} × ${columns} cases (lignes × colonnes) : sélectionnez une plage de même taille.`,
    };
  }
  return set((row, column) => clipboard.values[row]![column]!);
}

export interface PasteAction {
  label: string;
  operation: PasteOperation;
}

/** Ce que le presse-papiers permet de coller sur des états entiers. */
export function pasteActions(
  view: WorkflowView,
  clipboard: PermissionClipboard | null,
  targets: readonly string[],
): PasteAction[] {
  const states = targets.flatMap((key) => stateOf(view, key) ?? []);
  if (!clipboard || states.length === 0) {
    return [];
  }
  const where = states.length > 1 ? ` sur ${states.length} états` : "";
  switch (clipboard.kind) {
    case "state":
      return [
        {
          label: `Coller les permissions de « ${clipboard.sourceId} »${where}`,
          operation: { type: "setPermissionMaps", cells: states.flatMap((state) => replaced(view, state, clipboard)) },
        },
      ];
    case "permission":
      return [
        {
          label: `Coller « ${clipboard.permission} » de « ${clipboard.sourceId} »${where}`,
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
      const like = `comme dans « ${clipboard.sourceId} »${where}`;
      return [
        {
          label: `Ajouter le rôle « ${clipboard.role} » ${like}`,
          operation: { type: "changePermissionMaps", cells, addRoles: [clipboard.role] },
        },
        {
          label: `Retirer le rôle « ${clipboard.role} » ${like}`,
          operation: { type: "changePermissionMaps", cells, removeRoles: [clipboard.role] },
        },
      ];
    }
    case "cells":
      return [];
  }
}

/** Les cases à écrire pour que l'état ait les maps de l'état copié. */
function replaced(
  view: WorkflowView,
  state: StateView,
  { maps, declared }: Extract<PermissionClipboard, { kind: "state" }>,
): CellValue[] {
  const copied = new Set(maps.map(({ permission }) => permission));
  const managed = new Set(view.permissions);
  const handled = new Set(declared);
  const dropped = unique(state.permissionMaps.map(({ name }) => name)).filter(
    // Entre deux workflows, les permissions que la source ne gère pas sont gardées.
    (name) => !copied.has(name) && !(managed.has(name) && !handled.has(name)),
  );
  return [
    ...maps.map(({ permission, value }) => ({ stateKey: state.key, permission, value })),
    ...dropped.map((permission) => ({ stateKey: state.key, permission, value: null })),
  ];
}
