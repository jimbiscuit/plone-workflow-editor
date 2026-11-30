import { useContext } from "react";
import type { StateChanges } from "../../src/core/edit/operations";
import type { ProblemView } from "../../src/core/validate/rules";
import type { StateView } from "../../src/core/view/workflowView";
import { ChangeMark, ChangesContext, RemovedRow } from "../ChangeMark";
import { duplicateRequest, sendOperation } from "../editing";
import { ActionButton, PanelHeader, type PanelProps, Raw, Section, yesNo } from "./common";
import { FormContext, TextField } from "./fields";
import { StatePermissions } from "./StatePermissions";
import { TranslationInfo } from "./TranslationInfo";

export function StatePanel({
  view,
  state,
  problems,
  onSelect,
}: PanelProps & { state: StateView; problems: ProblemView[] }) {
  const { disabled } = useContext(FormContext);
  const exits = view.edges.filter((edge) => edge.source === state.key);
  const changes = useContext(ChangesContext);
  const diff = changes?.states[state.key];
  const removedExits = (changes?.deleted.edges ?? []).filter(
    (edge) =>
      edge.source.kind === "state" && edge.source.key === state.key && !exits.some(({ key }) => key === edge.key),
  );
  const initial = state.key === view.initialStateKey;
  const change = (changes: StateChanges) => sendOperation({ type: "setState", key: state.key, changes });

  const destination = (key: string) => {
    const ghost = view.ghosts.find((candidate) => candidate.key === key);
    if (ghost) {
      return (
        <span className="broken-text">
          {ghost.missing === "state" ? "état" : "transition"} « {ghost.name} » introuvable
        </span>
      );
    }
    return (
      <button type="button" className="link" onClick={() => onSelect({ kind: "state", key })}>
        {key}
      </button>
    );
  };

  return (
    <>
      <PanelHeader kind="État" name={state.id} xml={{ kind: "state", key: state.key }} change={diff}>
        <ActionButton onClick={() => sendOperation({ type: "renameState", key: state.key })}>Renommer</ActionButton>
        <ActionButton onClick={() => sendOperation(duplicateRequest(state.key))}>Dupliquer</ActionButton>
        <ActionButton disabled={initial} onClick={() => sendOperation({ type: "setInitialState", key: state.key })}>
          Définir comme initial
        </ActionButton>
        <ActionButton onClick={() => sendOperation({ type: "deleteState", key: state.key })}>Supprimer</ActionButton>
      </PanelHeader>
      <p className="empty">État initial : {yesNo(initial)}</p>
      <TextField
        label="title"
        value={state.title}
        before={diff?.fields.title}
        onCommit={(title) => change({ title })}
      />
      <TranslationInfo kind="state" entityKey={state.key} />
      <TextField
        label="description"
        multiline
        value={state.description}
        before={diff?.fields.description}
        onCommit={(description) => change({ description })}
      />
      <Section title={`Transitions de sortie (${exits.length})`}>
        <ul className="exits">
          {exits.map(({ key, transitionId, transitionKey, target }) => (
            <li key={key} className={changes?.edges[key] && `change-bar ${changes.edges[key]}`}>
              <span>
                {transitionKey === null ? (
                  <span>{transitionId}</span>
                ) : (
                  <button
                    type="button"
                    className="link"
                    onClick={() => onSelect({ kind: "transition", key: transitionKey })}
                  >
                    {transitionId}
                  </button>
                )}{" "}
                → {destination(target)} {changes?.edges[key] && <ChangeMark kind={changes.edges[key]} />}
              </span>
              <button
                type="button"
                className="icon"
                title="Supprimer la flèche"
                aria-label={`Supprimer la flèche ${transitionId}`}
                disabled={disabled}
                onClick={() => sendOperation({ type: "deleteExit", edge: key })}
              >
                ✕
              </button>
            </li>
          ))}
          {removedExits.map(({ key, transitionId, target }) => (
            <li key={`-${key}`}>
              <RemovedRow>
                {transitionId} → {target.kind === "state" ? target.id : target.name}
              </RemovedRow>
            </li>
          ))}
        </ul>
      </Section>
      <StatePermissions view={view} state={state} problems={problems} />
      <Raw excerpts={state.raw} diff={diff?.raw} />
    </>
  );
}
