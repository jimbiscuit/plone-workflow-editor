// Role editor for one or several cells. Each click is a relative edit: two quick
// clicks do not overwrite each other.

import { type KeyboardEvent, useContext, useState } from "react";
import { acquiredChanged, describeMap, removedRoles, roleChange } from "../../src/core/diff/display";
import { cellKey, type ChangeKind } from "../../src/core/diff/types";
import type { CellPatch } from "../../src/core/edit/permissions";
import type { ProblemView } from "../../src/core/validate/rules";
import {
  type CellRange,
  cellsOf,
  cellValue,
  copyCells,
  copyRole,
  knownRoles,
  pasteOnRange,
} from "../../src/core/view/permissions";
import type { EntityRef, WorkflowView } from "../../src/core/view/workflowView";
import { ProblemList } from "../Alert";
import { beforeText, ChangeMark, ChangesContext } from "../ChangeMark";
import { ClipboardContext, copy } from "../clipboard";
import { sendOperation } from "../editing";
import { problemsOfRange } from "../problems";
import { ActionButton, Raw } from "./common";
import { FormContext } from "./fields";

/** One checkbox for several cells: indeterminate if their values differ. */
function TriCheckbox({
  label,
  checked,
  mixed,
  change,
  onToggle,
}: {
  label: string;
  checked: boolean;
  mixed: boolean;
  change?: ChangeKind;
  onToggle: () => void;
}) {
  const { disabled } = useContext(FormContext);
  return (
    <label className={change ? `field checkbox change-bar ${change}` : "field checkbox"}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        ref={(input) => {
          if (input) {
            input.indeterminate = mixed;
          }
        }}
        onChange={onToggle}
      />
      <span>{label}</span>
      {change && <ChangeMark kind={change} />}
    </label>
  );
}

export function CellEditor({ view, range }: { view: WorkflowView; range: CellRange }) {
  const { disabled } = useContext(FormContext);
  const [other, setOther] = useState("");
  const cells = cellsOf(range);
  const stateOf = (key: string) => view.states.find((state) => state.key === key)!;
  const values = cells.map(({ stateKey, permission }) => cellValue(stateOf(stateKey), permission));
  const missing = values.filter((value) => value === null).length;
  const change = (patch: CellPatch) => sendOperation({ type: "changePermissionMaps", cells, ...patch });

  // Without a map, DCWorkflow acquires the permission.
  const acquired = values.filter((value) => value?.acquired ?? true).length;
  const changes = useContext(ChangesContext);
  const diffs = cells.map(({ stateKey, permission }) => changes?.cells[cellKey(stateKey, permission)]);
  // A role removed from everywhere is still offered: it can be put back.
  const removed = diffs.flatMap((diff, index) => (diff ? removedRoles(diff.before, values[index]!) : []));
  const known = [...new Set([...knownRoles(view), ...removed])].sort();
  /** `modified` if some selected cells gained the role and others lost it. */
  const changeOf = (role: string): ChangeKind | undefined => {
    const kinds = new Set(diffs.flatMap((diff, index) => roleChange(diff, values[index]!, role) ?? []));
    return kinds.size > 1 ? "modified" : [...kinds][0];
  };
  /** A single column: a role of this state can be copied. */
  const source = range.stateKeys.length === 1 ? stateOf(range.stateKeys[0]!) : null;

  const maps = cells.flatMap(({ stateKey, permission }) =>
    stateOf(stateKey).permissionMaps.filter(({ name }) => name === permission),
  );
  const repeated = maps.length > values.length - missing;

  const addOther = (event: KeyboardEvent<HTMLInputElement>) => {
    const role = other.trim();
    if (event.key === "Enter" && role && !disabled) {
      setOther("");
      change({ addRoles: [role] });
    }
  };

  return (
    <div className="cell-editor">
      {missing > 0 && (
        <p className="empty">
          {cells.length === 1 ? "No permission-map" : `Cells without a permission-map: ${missing}`}: the permission
          is acquired, with no role.
        </p>
      )}
      {repeated && <p className="broken-text">Several permission-maps for the same permission: see the XML.</p>}
      {cells.length === 1 && diffs[0] && <p className="empty">{beforeText(describeMap(diffs[0].before))}</p>}
      <TriCheckbox
        label="acquired"
        change={diffs.some((diff, index) => acquiredChanged(diff, values[index]!)) ? "modified" : undefined}
        checked={acquired === values.length}
        mixed={acquired > 0 && acquired < values.length}
        onToggle={() => change({ acquired: acquired < values.length })}
      />
      <div className="roles" role="group" aria-label="Roles">
        {known.map((role) => {
          const count = values.filter((value) => value?.roles.includes(role)).length;
          return (
            <div className="role-row" key={role}>
              <TriCheckbox
                label={role}
                change={changeOf(role)}
                checked={count === values.length}
                mixed={count > 0 && count < values.length}
                onToggle={() => change(count === values.length ? { removeRoles: [role] } : { addRoles: [role] })}
              />
              {source?.permissionMaps.some(({ roles }) => roles.includes(role)) && (
                <button
                  type="button"
                  className="link copy-role"
                  title={`Copy role “${role}”: all the permissions where “${source.id}” has it`}
                  aria-label={`Copy role ${role}`}
                  onClick={() => copy(copyRole(view, source.key, role))}
                >
                  copy
                </button>
              )}
            </div>
          );
        })}
      </div>
      <input
        type="text"
        className="other-role"
        aria-label="Other role"
        placeholder="Other role, then Enter"
        value={other}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => setOther(event.target.value)}
        onKeyDown={addOther}
      />
      <div className="actions">
        {missing > 0 && (
          <ActionButton onClick={() => change({ acquired: true })}>
            {cells.length === 1 ? "Create the map" : "Create the maps"}
          </ActionButton>
        )}
        <ActionButton
          disabled={missing === values.length}
          onClick={() =>
            sendOperation({ type: "setPermissionMaps", cells: cells.map((cell) => ({ ...cell, value: null })) })
          }
        >
          {cells.length === 1 ? "Remove the map" : "Remove the maps"}
        </ActionButton>
      </div>
      <Raw excerpts={maps.flatMap((map) => map.raw)} />
    </div>
  );
}

/** Copy and paste cells. */
export function CellClipboard({ view, range }: { view: WorkflowView; range: CellRange }) {
  const clipboard = useContext(ClipboardContext);
  const paste = clipboard && pasteOnRange(clipboard, range);
  return (
    <div className="actions">
      <button type="button" onClick={() => copy(copyCells(view, range))}>
        Copy
      </button>
      <ActionButton
        disabled={!paste || "error" in paste}
        onClick={() => paste && "operation" in paste && sendOperation(paste.operation)}
      >
        Paste
      </ActionButton>
      {paste && "error" in paste && <p className="empty">{paste.error}</p>}
    </div>
  );
}

/** Right panel when matrix cells are selected. */
export function CellPanel({
  view,
  range,
  problems,
  onSelect,
}: {
  view: WorkflowView;
  range: CellRange;
  problems: ProblemView[];
  onSelect: (ref: EntityRef) => void;
}) {
  const { permissions, stateKeys } = range;
  const single = permissions.length === 1 && stateKeys.length === 1;
  const state = stateKeys.length === 1 ? view.states.find(({ key }) => key === stateKeys[0]) : undefined;
  return (
    <>
      <ProblemList problems={problemsOfRange(problems, range)} />
      <div className="panel-header">
        <span className="panel-kind">{single ? "Case" : `${permissions.length} × ${stateKeys.length} cases`}</span>
        <h2>{permissions.length === 1 ? permissions[0] : `${permissions.length} permissions`}</h2>
        <p className="empty">
          {state ? (
            <button type="button" className="link" onClick={() => onSelect({ kind: "state", key: state.key })}>
              State {state.key}
            </button>
          ) : (
            `${stateKeys.length} states`
          )}
        </p>
      </div>
      <CellClipboard view={view} range={range} />
      {/* The key clears the “Other role” field when the selection changes. */}
      <CellEditor key={JSON.stringify(range)} view={view} range={range} />
    </>
  );
}
