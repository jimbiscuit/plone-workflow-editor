// Édition des permission-maps et des permissions gérées.
//
// Toutes les modifications sont calculées sur le document d'origine, sans le
// relire entre deux cases : un collage peut en toucher des centaines. Pour
// qu'elles ne se chevauchent pas, les insertions faites au même endroit sont
// groupées, et aucune ne s'ancre « après » un élément supprimé.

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

/** Contenu voulu d'une case ; `null` : pas de `<permission-map>`. */
export interface CellValue extends CellRef {
  value: MapValue | null;
}

/** Modification relative : calculée sur le texte courant, elle n'écrase rien d'autre. */
export interface CellPatch {
  acquired?: boolean;
  addRoles?: string[];
  removeRoles?: string[];
}

export interface CellPlan {
  edits: TextEdit[];
  /** Ce qui n'a pas été écrit, à signaler à l'utilisateur. */
  notice?: string;
}

/**
 * Sans map, DCWorkflow acquiert la permission sans lui donner de rôle : une map
 * créée avec cette valeur ne change rien au comportement.
 */
const MISSING: MapValue = { acquired: true, roles: [] };

const unique = (roles: readonly string[]) => [...new Set(roles.map((role) => role.trim()).filter(Boolean))];

/** Ni l'ordre ni les doublons des rôles ne comptent. */
export function sameValue(a: MapValue | null, b: MapValue | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  const roles = new Set(a.roles);
  const others = new Set(b.roles);
  return a.acquired === b.acquired && roles.size === others.size && [...roles].every((role) => others.has(role));
}

/** Les rôles d'une map après modification : ceux qui restent en place, puis les nouveaux. */
interface RoleChange {
  /** Rangs des `<permission-role>` conservés. */
  keep: Set<number>;
  added: string[];
}

interface Insertion {
  position: InsertPosition;
  xml: string;
}

/** Un seul `insertChild` par ancre : deux insertions au même point pourraient se chevaucher. */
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

  // Dans une liste triée, un rôle prend sa place ; sinon il va à la fin.
  const sorted = isSorted(roles.map(({ value }) => value));
  const last = kept.at(-1);
  const ordered = last && sorted ? [...added].sort() : added;
  const insertions = ordered.map((role): Insertion => {
    const next = sorted ? kept.find(({ value }) => value > role) : undefined;
    const position: InsertPosition = next
      ? { before: next.source }
      : last
        ? { after: last.source }
        : // Tous les rôles sont retirés : les nouveaux prennent leur place.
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
 * Place d'une nouvelle map, d'après l'ordre des `<permission>` : après la
 * précédente, sinon avant la suivante.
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
  // Toutes les maps sont retirées : la nouvelle prend leur place.
  const removed = state.permissionMaps[0]?.source;
  if (removed) {
    return { before: removed };
  }
  const header = state.source.children.filter(({ name }) => name === "exit-transition" || name === "description").at(-1);
  return header ? { after: header } : "last";
}

/** Les cases à changer d'un état. `wanted` reçoit la map actuelle, ou `undefined`. */
interface Change {
  permission: string;
  wanted: (current: PermissionMap | undefined) => { value: MapValue; roles: RoleChange | null } | null;
}

/** `order` : les permissions déclarées, dans l'ordre où placer les nouvelles maps. */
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
      fail(`L'état « ${state.id} » a plusieurs permission-maps pour « ${permission} » : modifiez-les dans le XML.`);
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
    // Pour une case répétée, la dernière valeur l'emporte.
    changes.set(permission, { permission, wanted });
  }

  const order = [...new Set(workflow.permissions.map(({ value }) => value))];
  const skipped = new Set<string>();
  const edits = [...byState].flatMap(([key, changes]) =>
    editState(document, stateAt(workflow, key), [...changes.values()], order, skipped),
  );
  const notice =
    skipped.size > 0
      ? `Aucune permission-map n'a été créée pour des permissions non déclarées : ${list([...skipped])}.`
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
          // Sans rôle ajouté ni retiré, les rôles ne sont pas touchés.
          roles: fresh.length > 0 || keep.size < current.roles.length ? { keep, added: fresh } : null,
        };
      },
    })),
  );
}

// Permissions gérées

const declarations = (workflow: Workflow, name: string) => workflow.permissions.filter(({ value }) => value === name);

/** Message d'erreur pour une permission à ajouter, ou `undefined` si elle convient. */
export function permissionError(workflow: Workflow, name: string): string | undefined {
  if (name.trim() === "") {
    return "Nom de permission vide.";
  }
  return declarations(workflow, name.trim()).length > 0 ? `« ${name.trim()} » est déjà déclarée.` : undefined;
}

/** Clés des états sans map pour cette permission. */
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

/** Texte de la confirmation de suppression d'une permission. */
export function removalImpact(workflow: Workflow, name: string): string {
  if (declarations(workflow, name).length > 1) {
    return "Elle est déclarée plusieurs fois : seule la dernière déclaration sera retirée, et les permission-maps sont conservées.";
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
      ? `États qui ont une permission-map pour elle : ${list(mapped)}.`
      : "Aucun état n'a de permission-map pour elle.",
    ...guards.map(([kind, ids]) => `Guards qui la citent, conservés (${kind}) : ${list(ids)}.`),
  ].join("\n");
}

/** Vrai si retirer la permission pose la question de ses maps. */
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
    return fail(`La permission « ${name} » n'est plus déclarée.`);
  }
  keepComments(document, declaration);
  const edits = removeElement(document, declaration);
  // Une autre déclaration subsiste : les maps restent justifiées.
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
