// Matrix view: states as columns, permissions as rows. The rectangular selection
// works like in a spreadsheet.

import { type KeyboardEvent, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { describeMap, formerValue, interleave, removedRoles } from "../src/core/diff/display";
import { cellKey } from "../src/core/diff/types";
import type { ProblemView } from "../src/core/validate/rules";
import {
  type CellRef,
  cellValue,
  copyCells,
  type MatrixAxes,
  type MatrixFilter,
  pasteOnRange,
  permissionRows,
  rangeBetween,
  textFilter,
} from "../src/core/view/permissions";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { AddPermissionRow } from "./AddPermissionRow";
import { AlertIcon } from "./Alert";
import { beforeText, ChangeMark, ChangesContext, EntityMark, RemovedRow, RemovedValues } from "./ChangeMark";
import { ClipboardContext, copy, permissionItems, targetsOf } from "./clipboard";
import { ContextMenu, type MenuState } from "./ContextMenu";
import { sendOperation } from "./editing";
import { isMarking, toggleMark } from "./marks";
import { type Alert, alertOf, problemsByCell, problemsOf } from "./problems";
import { ShowRolesContext } from "./showRoles";

/** The start cell of the selection and the one holding the cursor. */
export interface MatrixCursor {
  anchor: CellRef;
  focus: CellRef;
}

export interface MatrixProps {
  view: WorkflowView;
  filter: MatrixFilter;
  /** The rows and columns the filter lets through. */
  axes: MatrixAxes;
  problems: ProblemView[];
  cursor: MatrixCursor | null;
  onCursor: (cursor: MatrixCursor | null) => void;
  selection: EntityRef;
  onSelect: (ref: EntityRef) => void;
  /** Multiple selection of states, shared with the graph. */
  marked: string[];
  onMark: (keys: string[]) => void;
  /** False when the XML is invalid. */
  editable: boolean;
}

const STEPS: Record<string, [row: number, column: number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

/** True if Ctrl+C and Ctrl+V must remain those of the browser. */
const isTextTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement ||
  // “search”: the filters. Pasting text there must not paste cells.
  (target instanceof HTMLInputElement && (target.type === "text" || target.type === "search"));

export function Matrix({
  view,
  filter,
  axes,
  problems,
  cursor,
  onCursor,
  selection,
  onSelect,
  marked,
  onMark,
  editable,
}: MatrixProps) {
  const clipboard = useContext(ClipboardContext);
  const showRoles = useContext(ShowRolesContext);
  const { rows, stateKeys } = axes;
  const allRows = useMemo(() => permissionRows(view), [view]);
  const changes = useContext(ChangesContext);
  // Deleted rows and columns are only displayed: the keyboard, the selection and
  // pastes only know the axes. They are placed among all the others, then
  // filtered like them.
  const permissionMatches = textFilter(filter.permissions);
  const stateMatches = textFilter(filter.states);
  const visibleRows = new Set(rows.map(({ permission }) => permission));
  const visibleStates = new Set(stateKeys);
  const shownRows = interleave(
    allRows.map(({ permission }) => permission),
    changes?.deleted.rows ?? [],
    (permission) => permission,
  ).filter((row) => (row.deleted ? !permissionMatches || permissionMatches(row.item) : visibleRows.has(row.key)));
  const columns = interleave(
    view.states.map(({ key }) => key),
    changes?.deleted.states ?? [],
    ({ key }) => key,
  ).filter((column) =>
    column.deleted
      ? !stateMatches || stateMatches(column.key, column.item.title)
      : visibleStates.has(column.key),
  );
  const range = cursor && rangeBetween(axes, cursor.anchor, cursor.focus);
  /** “3 of 31” when the filter hides some. */
  const counted = (shown: number, total: number) => (shown === total ? `${total}` : `${shown} of ${total}`);
  const byCell = useMemo(() => problemsByCell(problems), [problems]);
  const [message, setMessage] = useState("");
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const grid = useRef<HTMLTableElement>(null);
  const dragging = useRef(false);

  // The actions of an open menu designate elements that may have changed.
  useEffect(closeMenu, [view, editable, closeMenu]);
  // A refusal only applies to the current selection and clipboard.
  useEffect(() => setMessage(""), [JSON.stringify(cursor), clipboard]);

  useEffect(() => {
    const release = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", release);
    return () => window.removeEventListener("mouseup", release);
  }, []);

  // Ctrl+C and Ctrl+V also work when the focus is in the right panel.
  const shortcut = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  shortcut.current = (event) => {
    const key = event.key.toLowerCase();
    if (!range || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
      return;
    }
    // Text selected with the mouse keeps the browser copy.
    if ((key !== "c" && key !== "v") || isTextTarget(event.target) || window.getSelection()?.toString()) {
      return;
    }
    event.preventDefault();
    if (key === "c") {
      copy(copyCells(view, range));
      return;
    }
    if (!editable) {
      setMessage("The XML is invalid: fix it before pasting.");
      return;
    }
    if (!clipboard) {
      setMessage("The permission clipboard is empty.");
      return;
    }
    const paste = pasteOnRange(clipboard, range);
    if ("error" in paste) {
      setMessage(paste.error);
    } else {
      setMessage("");
      sendOperation(paste.operation);
    }
  };
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => shortcut.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const move = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      onCursor(null);
      return;
    }
    const step = STEPS[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey || !rows[0] || stateKeys[0] === undefined) {
      return;
    }
    event.preventDefault();
    const first = { permission: rows[0].permission, stateKey: stateKeys[0] };
    if (!cursor || !range) {
      onCursor({ anchor: first, focus: first });
      return;
    }
    const clamp = (value: number, length: number) => Math.max(0, Math.min(length - 1, value));
    const row = rows.findIndex(({ permission }) => permission === cursor.focus.permission);
    const column = stateKeys.indexOf(cursor.focus.stateKey);
    const focus = {
      permission: rows[clamp(row + step[0], rows.length)]!.permission,
      stateKey: stateKeys[clamp(column + step[1], stateKeys.length)]!,
    };
    onCursor({ anchor: event.shiftKey ? cursor.anchor : focus, focus });
  };

  // The cursor cell stays visible.
  useEffect(() => {
    grid.current?.querySelector(".cursor")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [cursor?.focus.permission, cursor?.focus.stateKey]);

  const icon = (alert: Alert | null) => alert && <AlertIcon alert={alert} />;
  const selectedRows = new Set(range?.permissions);
  const selectedColumns = new Set(range?.stateKeys);

  return (
    <div className="matrix">
      {message && (
        <p className="matrix-message" role="status">
          {message}
        </p>
      )}
      {((permissionMatches && shownRows.length === 0) || (stateMatches && columns.length === 0)) && (
        <p className="matrix-message" role="status">
          {columns.length === 0 ? "No state" : "No permission"} matches the filter.
        </p>
      )}
      <div className="matrix-scroll">
        <table ref={grid} role="grid" aria-multiselectable tabIndex={0} onKeyDown={move}>
          <thead>
            <tr>
              <th className="corner">
                {counted(rows.length, allRows.length)} permissions × {counted(stateKeys.length, view.states.length)} states
              </th>
              {columns.map((column) => {
                if (column.deleted) {
                  return (
                    <th key={`-${column.key}`} className="state-header removed change-bar deleted" scope="col">
                      <ChangeMark kind="deleted" /> <span className="removed-text">{column.item.id}</span>
                    </th>
                  );
                }
                const state = view.states.find(({ key }) => key === column.key)!;
                const changed = changes?.states[state.key];
                const classes = [
                  "state-header",
                  changed && `change-bar ${changed.kind}`,
                  selectedColumns.has(state.key) && "in-range",
                  selection.kind === "state" && selection.key === state.key && !range && "selected",
                  marked.includes(state.key) && "marked",
                ];
                return (
                  <th
                    key={state.key}
                    className={classes.filter(Boolean).join(" ")}
                    scope="col"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      const targets = targetsOf(marked, state.key);
                      const items = permissionItems(view, clipboard, state.key, targets, showRoles).filter(
                        (item) => editable || item.always,
                      );
                      setMenu({ x: event.clientX, y: event.clientY, items });
                    }}
                  >
                    <button
                      type="button"
                      title={state.title ? `${state.key} : ${state.title}` : state.key}
                      onClick={(event) => {
                        if (isMarking(event)) {
                          onMark(toggleMark(marked, selection, state.key));
                        } else {
                          onMark([]);
                          onCursor(null);
                          onSelect({ kind: "state", key: state.key });
                        }
                      }}
                    >
                      {state.key}
                    </button>
                    {changed && <EntityMark diff={changed} />}
                    {icon(alertOf(problemsOf(problems, { kind: "state", key: state.key })))}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row) => {
              if (row.deleted) {
                return (
                  <tr key={`-${row.key}`} className="removed">
                    <th scope="row" className="change-bar deleted">
                      <ChangeMark kind="deleted" /> <span className="removed-text">{row.item}</span>
                    </th>
                    {columns.map((column) => {
                      const former = changes && formerValue(changes, column, row.item);
                      return (
                        <td key={column.deleted ? `-${column.key}` : column.key} className="removed">
                          <span className="removed-text">{former ? describeMap(former) : "—"}</span>
                        </td>
                      );
                    })}
                  </tr>
                );
              }
              const { permission, declared } = rows.find((candidate) => candidate.permission === row.key)!;
              // A permission that is no longer managed keeps its row if states map it.
              const managed = changes?.permissions.added.includes(permission)
                ? "added"
                : changes?.permissions.deleted.some(({ item }) => item === permission)
                  ? "modified"
                  : undefined;
              const grouped = alertOf(
                problems.filter((problem) => problem.ref.kind === "workflow" && problem.permission === permission),
              );
              const header = [
                selectedRows.has(permission) && "in-range",
                !declared && "undeclared",
                grouped && `flagged ${grouped.severity}`,
                managed && `change-bar ${managed}`,
              ];
              return (
                <tr key={permission}>
                  <th scope="row" className={header.filter(Boolean).join(" ")}>
                    {permission}
                    {managed && <ChangeMark kind={managed} />}
                    {!declared && <span className="badge duplicate-badge">undeclared</span>}
                    {icon(grouped)}
                  </th>
                  {columns.map((column) => {
                    if (column.deleted) {
                      const former = cellValue(column.item, permission);
                      return (
                        <td key={`-${column.key}`} className="removed">
                          <span className="removed-text">{former ? describeMap(former) : "—"}</span>
                        </td>
                      );
                    }
                    const state = view.states.find(({ key }) => key === column.key)!;
                    const value = cellValue(state, permission);
                    const changed = changes?.cells[cellKey(state.key, permission)];
                    const alert = alertOf(byCell.get(JSON.stringify([state.key, permission])) ?? []);
                    const inRange = selectedRows.has(permission) && selectedColumns.has(state.key);
                    const here = { stateKey: state.key, permission };
                    const classes = [
                      value === null && "missing",
                      alert && `flagged ${alert.severity}`,
                      inRange && "in-range",
                      range &&
                        cursor?.focus.stateKey === state.key &&
                        cursor.focus.permission === permission &&
                        "cursor",
                      changed && `change-bar ${changed.kind}`,
                    ];
                    return (
                      <td
                        key={state.key}
                        className={classes.filter(Boolean).join(" ")}
                        aria-selected={inRange}
                        data-state={state.key}
                        data-permission={permission}
                        onMouseDown={(event) => {
                          if (event.button !== 0) {
                            return;
                          }
                          // Otherwise dragging would select text.
                          event.preventDefault();
                          window.getSelection()?.removeAllRanges();
                          // An input in progress in the panel is committed.
                          (document.activeElement as HTMLElement | null)?.blur();
                          grid.current?.focus({ preventScroll: true });
                          dragging.current = true;
                          onCursor({ anchor: event.shiftKey && cursor ? cursor.anchor : here, focus: here });
                        }}
                        onMouseEnter={(event) => {
                          if (dragging.current && event.buttons % 2 === 1 && cursor) {
                            onCursor({ anchor: cursor.anchor, focus: here });
                          }
                        }}
                      >
                        {value === null ? (
                          <span className="no-map" title="No permission-map">
                            —
                          </span>
                        ) : (
                          <>
                            {value.acquired && <span className="badge acquired-badge">acquired</span>}
                            <span className="cell-roles">{value.roles.join(", ")}</span>
                          </>
                        )}
                        {changed && (
                          <>
                            <ChangeMark
                              kind={changed.kind}
                              detail={beforeText(describeMap(changed.before))}
                              className="cell-change"
                            />
                            {changed.kind === "deleted" ? (
                              <RemovedRow>{describeMap(changed.before)}</RemovedRow>
                            ) : (
                              <RemovedValues values={removedRoles(changed.before, value)} />
                            )}
                          </>
                        )}
                        {icon(alert)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            <AddPermissionRow columns={columns.length} disabled={!editable} />
          </tbody>
        </table>
      </div>
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}
