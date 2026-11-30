import { useContext } from "react";
import type { ActionChanges, TransitionChanges } from "../../src/core/edit/operations";
import type { TransitionView } from "../../src/core/view/workflowView";
import { ChangeMark, ChangesContext, RemovedRow } from "../ChangeMark";
import { sendOperation } from "../editing";
import { ActionButton, GuardFields, PanelHeader, type PanelProps, Raw, Section } from "./common";
import { SelectField, TextField, withCurrent } from "./fields";
import { stateOptions } from "./options";
import { TranslationInfo } from "./TranslationInfo";

const TRIGGERS = [
  { value: "USER", label: "USER" },
  { value: "AUTOMATIC", label: "AUTOMATIC" },
];

export function TransitionPanel({ view, transition, onSelect }: PanelProps & { transition: TransitionView }) {
  const sources = view.edges.filter((edge) => edge.transitionKey === transition.key);
  const { action, newState, trigger } = transition;
  const changes = useContext(ChangesContext);
  const diff = changes?.transitions[transition.key];
  const before = diff?.fields ?? {};
  // Seule la première transition d'un identifiant a des flèches.
  const first = view.transitions.find(({ id }) => id === transition.id)?.key === transition.key;
  const removedSources = !first
    ? []
    : (changes?.deleted.edges ?? []).filter(
        (edge) =>
          (edge.transitionId === transition.id || edge.transitionId === diff?.renamedFrom) &&
          !view.edges.some(({ key }) => key === edge.key),
      );
  const change = (changes: TransitionChanges) =>
    sendOperation({ type: "setTransition", key: transition.key, changes });
  const changeAction = (changes: ActionChanges) => change({ action: changes });

  return (
    <>
      <PanelHeader
        kind="Transition"
        name={transition.id}
        xml={{ kind: "transition", key: transition.key }}
        change={diff}
      >
        <ActionButton onClick={() => sendOperation({ type: "renameTransition", key: transition.key })}>
          Renommer
        </ActionButton>
        <ActionButton onClick={() => sendOperation({ type: "deleteTransition", key: transition.key })}>
          Supprimer
        </ActionButton>
      </PanelHeader>
      <TextField
        label="title"
        value={transition.title}
        before={before.title}
        onCommit={(title) => change({ title })}
      />
      <TranslationInfo kind="transition" entityKey={transition.key} />
      <TextField
        label="description"
        multiline
        value={transition.description}
        before={before.description}
        onCommit={(description) => change({ description })}
      />
      <SelectField
        label="new_state"
        value={newState}
        before={before.newState}
        options={withCurrent(
          [{ value: "", label: "(reste dans le même état)" }, ...stateOptions(view)],
          newState,
          `${newState} (introuvable)`,
        )}
        onCommit={(value) => change({ newState: value })}
      />
      <SelectField
        label="trigger"
        value={trigger}
        before={before.trigger}
        options={withCurrent(TRIGGERS, trigger, trigger || "(non renseigné)")}
        onCommit={(value) => change({ trigger: value })}
      />
      <TextField
        label="before_script"
        value={transition.beforeScript}
        before={before.beforeScript}
        onCommit={(beforeScript) => change({ beforeScript })}
      />
      <TextField
        label="after_script"
        value={transition.afterScript}
        before={before.afterScript}
        onCommit={(afterScript) => change({ afterScript })}
      />
      <Section title={`États qui la proposent (${sources.length})`}>
        {sources.length === 0 && removedSources.length === 0 && <p className="empty">Aucun</p>}
        <ul>
          {sources.map(({ key, source }) => (
            <li key={key} className={changes?.edges[key] === "added" ? "change-bar added" : undefined}>
              <button type="button" className="link" onClick={() => onSelect({ kind: "state", key: source })}>
                {source}
              </button>{" "}
              {changes?.edges[key] === "added" && <ChangeMark kind="added" />}
            </li>
          ))}
          {removedSources.map(({ key, source }) => (
            <li key={`-${key}`}>
              <RemovedRow>{source.kind === "state" ? source.id : source.name}</RemovedRow>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Action">
        {!action && <p className="empty">Pas d'action : la première valeur saisie la crée.</p>}
        <TextField
          label="libellé"
          value={action?.text ?? ""}
          before={before["action.text"]}
          onCommit={(text) => changeAction({ text })}
        />
        <TextField
          label="url"
          value={action?.url ?? ""}
          before={before["action.url"]}
          onCommit={(url) => changeAction({ url })}
        />
        <TextField
          label="category"
          value={action?.category ?? ""}
          before={before["action.category"]}
          onCommit={(category) => changeAction({ category })}
        />
        <TextField
          label="icon"
          value={action?.icon ?? ""}
          before={before["action.icon"]}
          onCommit={(icon) => changeAction({ icon })}
        />
      </Section>
      <Section title="Guard">
        <GuardFields guard={transition.guard} diff={diff} onChange={(guard) => change({ guard })} />
      </Section>
      <Raw excerpts={transition.raw} diff={diff?.raw} />
    </>
  );
}
