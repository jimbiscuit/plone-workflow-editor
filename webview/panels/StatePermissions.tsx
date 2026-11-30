import { useContext } from "react";
import { describeMap, removedRoles, shownStateRows } from "../../src/core/diff/display";
import { cellKey } from "../../src/core/diff/types";
import type { ProblemView } from "../../src/core/validate/rules";
import {
  cellValue,
  copyRole,
  copyState,
  pasteActions,
  stateRoles,
  stateRows,
} from "../../src/core/view/permissions";
import type { StateView, WorkflowView } from "../../src/core/view/workflowView";
import { AlertIcon } from "../Alert";
import { beforeText, ChangeMark, ChangesContext, RemovedRow, RemovedValues } from "../ChangeMark";
import { ClipboardContext, copy } from "../clipboard";
import { sendOperation } from "../editing";
import { alertOf, problemsByCell } from "../problems";
import { ShowRolesContext } from "../showRoles";
import { CellClipboard, CellEditor } from "./CellPanel";
import { ActionButton, Section } from "./common";

/** Les permissions d'un état, une par une, avec le copier-coller des trois niveaux. */
export function StatePermissions({
  view,
  state,
  problems,
}: {
  view: WorkflowView;
  state: StateView;
  problems: ProblemView[];
}) {
  const clipboard = useContext(ClipboardContext);
  const showRoles = useContext(ShowRolesContext);
  const byCell = problemsByCell(problems);
  const rows = stateRows(view, state.key);
  const mapped = rows.filter(({ permission }) => cellValue(state, permission) !== null).length;
  const roles = stateRoles(state);
  const changes = useContext(ChangesContext);
  const shownRows = shownStateRows(
    rows.map(({ permission }) => permission),
    changes,
    state.key,
  );

  return (
    <Section title={`Permissions (${mapped} sur ${rows.length})`}>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => showRoles(state.key)}>
          Voir les permissions par rôle
        </button>
        <button type="button" onClick={() => copy(copyState(view, state.key))}>
          Copier les permissions
        </button>
        {pasteActions(view, clipboard, [state.key]).map(({ label, operation }) => (
          <ActionButton key={label} onClick={() => sendOperation(operation)}>
            {label}
          </ActionButton>
        ))}
      </div>
      {roles.length > 0 && (
        <p className="copy-roles">
          <span className="field-label">Copier un rôle :</span>
          {roles.map((role) => (
            <button type="button" className="chip" key={role} onClick={() => copy(copyRole(view, state.key, role))}>
              {role}
            </button>
          ))}
        </p>
      )}
      {shownRows.map((shown) => {
        if (shown.deleted) {
          return (
            <div className="permission" key={`-${shown.key}`}>
              <RemovedRow>{shown.item}</RemovedRow>
            </div>
          );
        }
        const { permission, declared } = rows.find((row) => row.permission === shown.key)!;
        const value = cellValue(state, permission);
        const alert = alertOf(byCell.get(JSON.stringify([state.key, permission])) ?? []);
        const range = { permissions: [permission], stateKeys: [state.key] };
        const changed = changes?.cells[cellKey(state.key, permission)];
        return (
          <details className="permission" key={permission}>
            <summary className={changed && `change-bar ${changed.kind}`}>
              <span className="permission-name">{permission}</span>
              {changed && <ChangeMark kind={changed.kind} detail={beforeText(describeMap(changed.before))} />}
              {!declared && <span className="badge duplicate-badge">non déclarée</span>}
              {alert && <AlertIcon alert={alert} />}
              <span className="permission-summary">{describeMap(value)}</span>
              {changed && <RemovedValues values={removedRoles(changed.before, value)} />}
            </summary>
            <CellClipboard view={view} range={range} />
            <CellEditor view={view} range={range} />
          </details>
        );
      })}
    </Section>
  );
}
