// Éditeur de rôles d'une ou plusieurs cases. Chaque clic est une édition
// relative : deux clics rapides ne s'écrasent pas.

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

/** Une case à cocher pour plusieurs cases : indéterminée si leurs valeurs diffèrent. */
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

  // Sans map, DCWorkflow acquiert la permission.
  const acquired = values.filter((value) => value?.acquired ?? true).length;
  const changes = useContext(ChangesContext);
  const diffs = cells.map(({ stateKey, permission }) => changes?.cells[cellKey(stateKey, permission)]);
  // Un rôle retiré de partout reste proposé : on peut le remettre.
  const removed = diffs.flatMap((diff, index) => (diff ? removedRoles(diff.before, values[index]!) : []));
  const known = [...new Set([...knownRoles(view), ...removed])].sort();
  /** `modified` si des cases de la sélection ont gagné le rôle et d'autres l'ont perdu. */
  const changeOf = (role: string): ChangeKind | undefined => {
    const kinds = new Set(diffs.flatMap((diff, index) => roleChange(diff, values[index]!, role) ?? []));
    return kinds.size > 1 ? "modified" : [...kinds][0];
  };
  /** Une seule colonne : on peut copier un rôle de cet état. */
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
          {cells.length === 1 ? "Pas de permission-map" : `Cases sans permission-map : ${missing}`} : la permission
          est acquise, sans rôle.
        </p>
      )}
      {repeated && <p className="broken-text">Plusieurs permission-maps pour une même permission : voir le XML.</p>}
      {cells.length === 1 && diffs[0] && <p className="empty">{beforeText(describeMap(diffs[0].before))}</p>}
      <TriCheckbox
        label="acquired"
        change={diffs.some((diff, index) => acquiredChanged(diff, values[index]!)) ? "modified" : undefined}
        checked={acquired === values.length}
        mixed={acquired > 0 && acquired < values.length}
        onToggle={() => change({ acquired: acquired < values.length })}
      />
      <div className="roles" role="group" aria-label="Rôles">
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
                  title={`Copier le rôle « ${role} » : toutes les permissions où « ${source.id} » l'a`}
                  aria-label={`Copier le rôle ${role}`}
                  onClick={() => copy(copyRole(view, source.key, role))}
                >
                  copier
                </button>
              )}
            </div>
          );
        })}
      </div>
      <input
        type="text"
        className="other-role"
        aria-label="Autre rôle"
        placeholder="Autre rôle, puis Entrée"
        value={other}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => setOther(event.target.value)}
        onKeyDown={addOther}
      />
      <div className="actions">
        {missing > 0 && (
          <ActionButton onClick={() => change({ acquired: true })}>
            {cells.length === 1 ? "Créer la map" : "Créer les maps"}
          </ActionButton>
        )}
        <ActionButton
          disabled={missing === values.length}
          onClick={() =>
            sendOperation({ type: "setPermissionMaps", cells: cells.map((cell) => ({ ...cell, value: null })) })
          }
        >
          {cells.length === 1 ? "Retirer la map" : "Retirer les maps"}
        </ActionButton>
      </div>
      <Raw excerpts={maps.flatMap((map) => map.raw)} />
    </div>
  );
}

/** Copier et coller des cases. */
export function CellClipboard({ view, range }: { view: WorkflowView; range: CellRange }) {
  const clipboard = useContext(ClipboardContext);
  const paste = clipboard && pasteOnRange(clipboard, range);
  return (
    <div className="actions">
      <button type="button" onClick={() => copy(copyCells(view, range))}>
        Copier
      </button>
      <ActionButton
        disabled={!paste || "error" in paste}
        onClick={() => paste && "operation" in paste && sendOperation(paste.operation)}
      >
        Coller
      </ActionButton>
      {paste && "error" in paste && <p className="empty">{paste.error}</p>}
    </div>
  );
}

/** Panneau de droite quand des cases de la matrice sont sélectionnées. */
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
              État {state.key}
            </button>
          ) : (
            `${stateKeys.length} états`
          )}
        </p>
      </div>
      <CellClipboard view={view} range={range} />
      {/* La clé vide le champ « Autre rôle » quand la sélection change. */}
      <CellEditor key={JSON.stringify(range)} view={view} range={range} />
    </>
  );
}
