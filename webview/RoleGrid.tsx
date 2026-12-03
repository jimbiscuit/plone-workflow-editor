// The permissions of a single state against the roles: a checkbox at each
// intersection.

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
  /** The role columns, in order. */
  roles: string[];
  onAddRole: (role: string) => void;
  /** The permission filter, as typed. */
  filter: string;
  problems: ProblemView[];
  /** False when the XML is invalid. */
  editable: boolean;
}

const PROMPT_WIDTH = 220;

/** The field that opens next to the “+”: Enter adds, Escape or a click elsewhere closes. */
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
      aria-label="Name of the role to add"
      placeholder="Role name, then Enter"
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
  /** The displayed rows: actions on a column only target them. */
  const rows = matches ? allRows.filter(({ permission }) => matches(permission)) : allRows;
  const visible = new Set(rows.map(({ permission }) => permission));
  const changes = useContext(ChangesContext);
  // Deleted rows are placed among all the others, then filtered like them.
  const shownRows = shownStateRows(
    allRows.map(({ permission }) => permission),
    changes,
    state.key,
  ).filter((row) => (row.deleted ? !matches || matches(row.item) : visible.has(row.key)));
  // A role the state lost keeps its column, even once the editor is reopened.
  const lost = Object.values(changes?.cells ?? {})
    .filter(({ stateKey }) => stateKey === state.key)
    .flatMap(({ permission, before }) => removedRoles(before, cellValue(state, permission)));
  const roles = [...columns, ...new Set(lost.filter((role) => !columns.includes(role)))];
  const byCell = problemsByCell(problems);
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  /** The hovered column, highlighted along with the row. */
  const [hovered, setHovered] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<{ x: number; y: number }>();
  /** The column that has just been requested, to be brought into view. */
  const [revealed, setRevealed] = useState<{ role: string }>();
  const scroller = useRef<HTMLDivElement>(null);

  // The actions of an open menu designate elements that may have changed.
  useEffect(closeMenu, [view, state.key, filter, editable, closeMenu]);

  // Only the horizontal scroll changes: the headers stay at the top.
  useEffect(() => {
    const grid = scroller.current;
    const header = revealed && grid?.querySelector<HTMLElement>(`th[data-role=${JSON.stringify(revealed.role)}]`);
    if (!grid || !header) {
      return;
    }
    const names = grid.querySelector<HTMLElement>("th.corner")!.offsetWidth;
    // The next column too: after the last one comes the “+”.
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

  /** A single edit, whatever the number of permissions. */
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

  /** Opens a header menu, on click as on right click. */
  const opens = (items: () => MenuItem[]) => (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const offered = items().filter((item) => editable || item.always);
    // Activated with the keyboard, the button has no pointer position.
    const box = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setMenu(
      offered.length > 0
        ? { x: keyboard ? box.left : event.clientX, y: keyboard ? box.bottom : event.clientY, items: offered }
        : undefined,
    );
  };

  const nothing = rows.length === 0;
  /** With a filter, the label says that hidden rows are not touched. */
  const acquiredWhere = matches ? "on the displayed permissions" : "everywhere";
  const roleWhere = matches ? "for the displayed permissions" : "for all permissions";

  const acquiredItems = (): MenuItem[] => [
    { label: `Check “acquired” ${acquiredWhere}`, disabled: nothing, action: () => everywhere({ acquired: true }) },
    {
      label: `Uncheck “acquired” ${acquiredWhere}`,
      disabled: nothing,
      action: () => everywhere({ acquired: false }),
    },
  ];

  const roleItems = (role: string) => (): MenuItem[] => {
    const copied = copyRole(view, state.key, role);
    return [
      {
        label: `Copy role “${role}”`,
        always: true,
        // Nothing to copy if the state has this role nowhere.
        disabled: copied === null,
        action: () => copy(copied),
      },
      { label: `Check ${roleWhere}`, disabled: nothing, action: () => everywhere({ addRoles: [role] }) },
      { label: `Uncheck ${roleWhere}`, disabled: nothing, action: () => everywhere({ removeRoles: [role] }) },
    ];
  };

  const rowItems = (permission: string) => (): MenuItem[] => {
    const paste = clipboard && pasteOnRange(clipboard, { permissions: [permission], stateKeys: [state.key] });
    return [
      { label: "Copy the permission", always: true, action: () => copy(copyPermission(view, state.key, permission)) },
      // Only a copied permission or cell can be pasted onto a row.
      ...(clipboard?.kind === "permission" && paste && "operation" in paste
        ? [
            {
              label: `Paste “${clipboard.permission}” from “${clipboard.sourceId}” here`,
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
  /** No role name is empty. */
  const ACQUIRED = "";

  return (
    <div className="role-grid" ref={scroller}>
      <table onMouseLeave={() => setHovered(null)}>
        <thead>
          <tr>
            <th className="corner">
              {rows.length === allRows.length ? allRows.length : `${rows.length} sur ${allRows.length}`} permissions ×{" "}
              {roles.length} roles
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
                title="Add a role"
                aria-label="Add a role"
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
                  {value === null && <span className="badge missing-badge">no map</span>}
                  {!declared && <span className="badge duplicate-badge">undeclared</span>}
                  {repeated && <span className="badge duplicate-badge">several maps</span>}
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
                      // Without a map, DCWorkflow acquires the permission.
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
          {/* `acquired`, the roles and the “+” column. */}
          <AddPermissionRow columns={roles.length + 2} disabled={!editable} />
        </tbody>
      </table>
      {prompt && editable && <RolePrompt at={prompt} onSubmit={addRole} onClose={() => setPrompt(undefined)} />}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}
