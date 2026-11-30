// Les permissions d'un seul état contre les rôles : une case à cocher à chaque
// croisement.

import { type MouseEvent, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  acquiredChanged,
  describeMap,
  removedRoles,
  roleChange,
  shownStateRows,
} from "../src/core/diff/display";
import { cellKey } from "../src/core/diff/types";
import type { CellPatch } from "../src/core/edit/permissions";
import type { ProblemView } from "../src/core/validate/rules";
import {
  cellsOf,
  cellValue,
  copyPermission,
  copyRole,
  pasteOnRange,
  stateRows,
  textFilter,
} from "../src/core/view/permissions";
import type { StateView, WorkflowView } from "../src/core/view/workflowView";
import { AddPermissionRow } from "./AddPermissionRow";
import { AlertIcon } from "./Alert";
import { beforeText, ChangeMark, ChangesContext } from "./ChangeMark";
import { ClipboardContext, copy } from "./clipboard";
import { ContextMenu, type MenuItem, type MenuState } from "./ContextMenu";
import { sendOperation } from "./editing";
import { alertOf, problemsByCell } from "./problems";

interface Props {
  view: WorkflowView;
  state: StateView;
  /** Les colonnes de rôles, dans l'ordre. */
  roles: string[];
  onAddRole: (role: string) => void;
  /** Le filtre des permissions, tel que saisi. */
  filter: string;
  problems: ProblemView[];
  /** Faux quand le XML est invalide. */
  editable: boolean;
}

const PROMPT_WIDTH = 220;

/** Le champ qui s'ouvre près du « + » : Entrée ajoute, Échap ou un clic ailleurs ferme. */
function RolePrompt({
  at,
  onSubmit,
  onClose,
}: {
  at: { x: number; y: number };
  onSubmit: (role: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <input
      type="text"
      className="role-prompt"
      aria-label="Nom du rôle à ajouter"
      placeholder="Nom du rôle, puis Entrée"
      style={{ left: Math.max(4, Math.min(at.x, window.innerWidth - PROMPT_WIDTH - 4)), top: at.y, width: PROMPT_WIDTH }}
      autoFocus
      spellCheck={false}
      value={name}
      onChange={(event) => setName(event.target.value)}
      onBlur={onClose}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && name.trim()) {
          onSubmit(name.trim());
          onClose();
        } else if (event.key === "Escape") {
          onClose();
        }
      }}
    />
  );
}

export function RoleGrid({ view, state, roles: columns, onAddRole, filter, problems, editable }: Props) {
  const clipboard = useContext(ClipboardContext);
  const allRows = stateRows(view, state.key);
  const matches = textFilter(filter);
  /** Les lignes affichées : les actions sur une colonne ne visent qu'elles. */
  const rows = matches ? allRows.filter(({ permission }) => matches(permission)) : allRows;
  const visible = new Set(rows.map(({ permission }) => permission));
  const changes = useContext(ChangesContext);
  // Les lignes supprimées sont placées parmi toutes les autres, puis filtrées comme elles.
  const shownRows = shownStateRows(
    allRows.map(({ permission }) => permission),
    changes,
    state.key,
  ).filter((row) => (row.deleted ? !matches || matches(row.item) : visible.has(row.key)));
  // Un rôle que l'état a perdu garde sa colonne, même une fois l'éditeur rouvert.
  const lost = Object.values(changes?.cells ?? {})
    .filter(({ stateKey }) => stateKey === state.key)
    .flatMap(({ permission, before }) => removedRoles(before, cellValue(state, permission)));
  const roles = [...columns, ...new Set(lost.filter((role) => !columns.includes(role)))];
  const byCell = problemsByCell(problems);
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  /** La colonne survolée, mise en évidence avec la ligne. */
  const [hovered, setHovered] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<{ x: number; y: number }>();
  /** La colonne qu'on vient de demander, à amener dans la vue. */
  const [revealed, setRevealed] = useState<{ role: string }>();
  const scroller = useRef<HTMLDivElement>(null);

  // Les actions d'un menu ouvert désignent des éléments qui ont pu changer.
  useEffect(closeMenu, [view, state.key, filter, editable, closeMenu]);

  // Seul le défilement horizontal change : les en-têtes restent en haut.
  useEffect(() => {
    const grid = scroller.current;
    const header = revealed && grid?.querySelector<HTMLElement>(`th[data-role=${JSON.stringify(revealed.role)}]`);
    if (!grid || !header) {
      return;
    }
    const names = grid.querySelector<HTMLElement>("th.corner")!.offsetWidth;
    // La colonne suivante aussi : après la dernière, c'est le « + ».
    const end = header.offsetLeft + header.offsetWidth + ((header.nextElementSibling as HTMLElement)?.offsetWidth ?? 0);
    if (header.offsetLeft - names < grid.scrollLeft) {
      grid.scrollLeft = header.offsetLeft - names;
    } else if (end > grid.scrollLeft + grid.clientWidth) {
      grid.scrollLeft = end - grid.clientWidth;
    }
  }, [revealed]);

  const addRole = (role: string) => {
    onAddRole(role);
    setRevealed({ role });
  };

  /** Une seule édition, quel que soit le nombre de permissions. */
  const change = (permissions: string[], patch: CellPatch) =>
    sendOperation({
      type: "changePermissionMaps",
      cells: cellsOf({ permissions, stateKeys: [state.key] }),
      ...patch,
    });
  const everywhere = (patch: CellPatch) =>
    change(
      rows.map(({ permission }) => permission),
      patch,
    );

  /** Ouvre un menu d'en-tête, au clic comme au clic droit. */
  const opens = (items: () => MenuItem[]) => (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const offered = items().filter((item) => editable || item.always);
    // Activé au clavier, le bouton n'a pas de position de pointeur.
    const box = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setMenu(
      offered.length > 0
        ? { x: keyboard ? box.left : event.clientX, y: keyboard ? box.bottom : event.clientY, items: offered }
        : undefined,
    );
  };

  const nothing = rows.length === 0;
  /** Avec un filtre, le libellé dit que les lignes masquées ne sont pas touchées. */
  const acquiredWhere = matches ? "sur les permissions affichées" : "partout";
  const roleWhere = matches ? "pour les permissions affichées" : "pour toutes les permissions";

  const acquiredItems = (): MenuItem[] => [
    { label: `Cocher « acquired » ${acquiredWhere}`, disabled: nothing, action: () => everywhere({ acquired: true }) },
    {
      label: `Décocher « acquired » ${acquiredWhere}`,
      disabled: nothing,
      action: () => everywhere({ acquired: false }),
    },
  ];

  const roleItems = (role: string) => (): MenuItem[] => {
    const copied = copyRole(view, state.key, role);
    return [
      {
        label: `Copier le rôle « ${role} »`,
        always: true,
        // Rien à copier si l'état n'a ce rôle nulle part.
        disabled: copied === null,
        action: () => copy(copied),
      },
      { label: `Cocher ${roleWhere}`, disabled: nothing, action: () => everywhere({ addRoles: [role] }) },
      { label: `Décocher ${roleWhere}`, disabled: nothing, action: () => everywhere({ removeRoles: [role] }) },
    ];
  };

  const rowItems = (permission: string) => (): MenuItem[] => {
    const paste = clipboard && pasteOnRange(clipboard, { permissions: [permission], stateKeys: [state.key] });
    return [
      { label: "Copier la permission", always: true, action: () => copy(copyPermission(view, state.key, permission)) },
      // Seules une permission ou une case copiées se collent sur une ligne.
      ...(clipboard?.kind === "permission" && paste && "operation" in paste
        ? [
            {
              label: `Coller « ${clipboard.permission} » de « ${clipboard.sourceId} » ici`,
              action: () => sendOperation(paste.operation),
            },
          ]
        : []),
    ];
  };

  const column = (name: string) => ({
    className: hovered === name ? "hovered" : undefined,
    onMouseEnter: () => setHovered(name),
  });
  /** Aucun nom de rôle n'est vide. */
  const ACQUIRED = "";

  return (
    <div className="role-grid" ref={scroller}>
      <table onMouseLeave={() => setHovered(null)}>
        <thead>
          <tr>
            <th className="corner">
              {rows.length === allRows.length ? allRows.length : `${rows.length} sur ${allRows.length}`} permissions ×{" "}
              {roles.length} rôles
            </th>
            <th
              scope="col"
              {...column(ACQUIRED)}
              className={hovered === ACQUIRED ? "acquired-column hovered" : "acquired-column"}
              onContextMenu={opens(acquiredItems)}
            >
              <button type="button" aria-haspopup="menu" onClick={opens(acquiredItems)}>
                <span>acquired</span>
              </button>
            </th>
            {roles.map((role) => (
              <th key={role} scope="col" data-role={role} {...column(role)} onContextMenu={opens(roleItems(role))}>
                <button type="button" title={role} aria-haspopup="menu" onClick={opens(roleItems(role))}>
                  <span>{role}</span>
                </button>
              </th>
            ))}
            <th className="add-column">
              <button
                type="button"
                className="add-button"
                title="Ajouter un rôle"
                aria-label="Ajouter un rôle"
                disabled={!editable}
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setPrompt({ x: box.left, y: box.bottom + 2 });
                }}
              >
                +
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {shownRows.map((row) => {
            if (row.deleted) {
              const former = changes?.cells[cellKey(state.key, row.item)]?.before ?? null;
              return (
                <tr key={`-${row.key}`} className="removed">
                  <th scope="row">
                    <ChangeMark kind="deleted" /> <span className="removed-text">{row.item}</span>
                  </th>
                  <td className="acquired-column removed">{former?.acquired && "✓"}</td>
                  {roles.map((role) => (
                    <td key={role} className="removed">
                      {former?.roles.includes(role) && "✓"}
                    </td>
                  ))}
                  <td className="add-column" />
                </tr>
              );
            }
            const { permission, declared } = rows.find((candidate) => candidate.permission === row.key)!;
            const changed = changes?.cells[cellKey(state.key, permission)];
            const value = cellValue(state, permission);
            const repeated = state.permissionMaps.filter(({ name }) => name === permission).length > 1;
            const alert = alertOf([
              ...(byCell.get(JSON.stringify([state.key, permission])) ?? []),
              ...problems.filter((problem) => problem.ref.kind === "workflow" && problem.permission === permission),
            ]);
            const classes = [value === null && "missing", !declared && "undeclared", alert && `flagged ${alert.severity}`];
            return (
              <tr key={permission} className={classes.filter(Boolean).join(" ")} data-permission={permission}>
                <th scope="row" onContextMenu={opens(rowItems(permission))}>
                  <button type="button" aria-haspopup="menu" onClick={opens(rowItems(permission))}>
                    {permission}
                  </button>
                  {value === null && <span className="badge missing-badge">sans map</span>}
                  {!declared && <span className="badge duplicate-badge">non déclarée</span>}
                  {repeated && <span className="badge duplicate-badge">plusieurs maps</span>}
                  {changed && <ChangeMark kind={changed.kind} detail={beforeText(describeMap(changed.before))} />}
                  {alert && <AlertIcon alert={alert} />}
                </th>
                <td
                  {...column(ACQUIRED)}
                  className={[
                    "acquired-column",
                    hovered === ACQUIRED && "hovered",
                    acquiredChanged(changed, value) && "cell-modified",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <label title={`acquired : ${permission}`}>
                    <input
                      type="checkbox"
                      aria-label={`acquired : ${permission}`}
                      // Sans map, DCWorkflow acquiert la permission.
                      checked={value?.acquired ?? true}
                      disabled={!editable}
                      onChange={(event) => change([permission], { acquired: event.target.checked })}
                    />
                  </label>
                  {acquiredChanged(changed, value) && <ChangeMark kind="modified" className="cell-change" />}
                </td>
                {roles.map((role) => {
                  const kind = roleChange(changed, value, role);
                  const { className } = column(role);
                  return (
                    <td
                      key={role}
                      data-role={role}
                      {...column(role)}
                      className={[className, kind && `cell-${kind}`].filter(Boolean).join(" ")}
                    >
                      <label title={`${role} : ${permission}`}>
                        <input
                          type="checkbox"
                          aria-label={`${role} : ${permission}`}
                          checked={value?.roles.includes(role) ?? false}
                          disabled={!editable}
                          onChange={(event) =>
                            change([permission], event.target.checked ? { addRoles: [role] } : { removeRoles: [role] })
                          }
                        />
                      </label>
                      {kind && <ChangeMark kind={kind} className="cell-change" />}
                    </td>
                  );
                })}
                <td className="add-column" />
              </tr>
            );
          })}
          {/* `acquired`, les rôles et la colonne du « + ». */}
          <AddPermissionRow columns={roles.length + 2} disabled={!editable} />
        </tbody>
      </table>
      {prompt && editable && <RolePrompt at={prompt} onSubmit={addRole} onClose={() => setPrompt(undefined)} />}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}
