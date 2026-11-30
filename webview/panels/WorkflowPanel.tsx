import { useContext, useEffect, useRef } from "react";
import { interleave } from "../../src/core/diff/display";
import type { WorkflowChanges } from "../../src/core/edit/operations";
import { ChangeMark, ChangesContext, EntityMark, RemovedRow } from "../ChangeMark";
import { sendOperation } from "../editing";
import { ActionButton, PanelHeader, Raw, Section, type WorkflowPanelProps } from "./common";
import { CheckboxField, FormContext, SelectField, TextField, withCurrent } from "./fields";
import { stateOptions } from "./options";
import { VariableFields } from "./VariableFields";

export function WorkflowPanel({ view, onSelect, createdVariable, onVariableShown }: WorkflowPanelProps) {
  const { disabled } = useContext(FormContext);
  const createdBlock = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const block = createdBlock.current;
    if (block) {
      block.open = true;
      block.scrollIntoView({ block: "nearest" });
      block.querySelector("summary")?.focus({ preventScroll: true });
      onVariableShown();
    }
  }, [createdVariable, view, onVariableShown]);
  const changes = useContext(ChangesContext);
  const diff = changes?.workflow;
  const before = diff?.fields ?? {};
  const permissions = interleave(
    view.permissions,
    changes?.permissions.deleted ?? [],
    (permission) => permission,
  );
  const variables = interleave(
    view.variables.map(({ key }) => key),
    changes?.deleted.variables ?? [],
    ({ key }) => key,
  );
  const initial = view.initialStateKey;
  const change = (changes: WorkflowChanges) => sendOperation({ type: "setWorkflow", changes });
  const options = stateOptions(view);
  return (
    <>
      <PanelHeader kind="Workflow" name={view.id} xml={{ kind: "workflow" }} change={diff}>
        <ActionButton onClick={() => sendOperation({ type: "createState" })}>Nouvel état</ActionButton>
      </PanelHeader>
      <TextField
        label="workflow_id"
        value={view.id}
        before={before.id}
        hint="Le dossier et workflows.xml ne sont pas modifiés."
        onCommit={(workflowId) => change({ workflowId })}
      />
      <TextField label="title" value={view.title} before={before.title} onCommit={(title) => change({ title })} />
      <TextField
        label="description"
        multiline
        value={view.description}
        before={before.description}
        onCommit={(description) => change({ description })}
      />
      <TextField
        label="state_variable"
        value={view.stateVariable}
        before={before.stateVariable}
        onCommit={(stateVariable) => change({ stateVariable })}
      />
      <SelectField
        label="initial_state"
        value={view.initialState}
        before={before.initialState}
        options={withCurrent(
          options,
          view.initialState,
          view.initialState ? `${view.initialState} (introuvable)` : "(non renseigné)",
        )}
        onCommit={(initialState) => change({ initialState })}
      />
      {initial !== null && (
        <button type="button" className="link" onClick={() => onSelect({ kind: "state", key: initial })}>
          Voir l'état initial
        </button>
      )}
      <CheckboxField
        label="manager_bypass"
        value={view.managerBypass}
        before={before.managerBypass}
        onCommit={(managerBypass) => change({ managerBypass })}
      />
      <Section title={`Permissions gérées (${view.permissions.length})`}>
        <ul className="managed">
          {permissions.map((shown, index) =>
            shown.deleted ? (
              <li key={index}>
                <RemovedRow>{shown.item}</RemovedRow>
              </li>
            ) : (
              <li key={index} className={changes?.permissions.added.includes(shown.key) ? "change-bar added" : undefined}>
                <span>
                  {shown.key} {changes?.permissions.added.includes(shown.key) && <ChangeMark kind="added" />}
                </span>
                <button
                  type="button"
                  className="icon"
                  title="Supprimer la permission"
                  aria-label={`Supprimer la permission ${shown.key}`}
                  disabled={disabled}
                  onClick={() => sendOperation({ type: "removePermission", name: shown.key })}
                >
                  ✕
                </button>
              </li>
            ),
          )}
        </ul>
        <button
          type="button"
          className="link"
          disabled={disabled}
          onClick={() => sendOperation({ type: "addPermission" })}
        >
          + Ajouter une permission…
        </button>
      </Section>
      <Section title={`Variables (${view.variables.length})`}>
        {variables.map((shown) => {
          if (shown.deleted) {
            return <RemovedRow key={`-${shown.key}`}>{shown.item.id}</RemovedRow>;
          }
          const variable = view.variables.find(({ key }) => key === shown.key)!;
          const changed = changes?.variables[variable.key];
          return (
            <details key={variable.key} ref={variable.key === createdVariable ? createdBlock : undefined}>
              <summary className={changed && `change-bar ${changed.kind}`}>
                {variable.id} {changed && <EntityMark diff={changed} />}
              </summary>
              <VariableFields variable={variable} />
            </details>
          );
        })}
        <button
          type="button"
          className="link"
          disabled={disabled}
          onClick={() => sendOperation({ type: "createVariable" })}
        >
          + Ajouter une variable…
        </button>
      </Section>
      <Raw title="Sections non gérées (lecture seule)" excerpts={view.raw} diff={diff?.raw} />
    </>
  );
}
