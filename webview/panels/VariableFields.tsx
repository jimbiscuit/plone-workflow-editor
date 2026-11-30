import { useContext } from "react";
import type { VariableChanges } from "../../src/core/edit/operations";
import type { VariableView } from "../../src/core/view/workflowView";
import { ChangesContext } from "../ChangeMark";
import { sendOperation } from "../editing";
import { ActionButton, GuardFields, Raw } from "./common";
import { CheckboxField, SelectField, TextField } from "./fields";

const KINDS = [
  { value: "", label: "(aucun)" },
  { value: "value", label: "valeur" },
  { value: "expression", label: "expression" },
];

export function VariableFields({ variable }: { variable: VariableView }) {
  const change = (changes: VariableChanges) => sendOperation({ type: "setVariable", key: variable.key, changes });
  const fallback = variable.default;
  const diff = useContext(ChangesContext)?.variables[variable.key];
  const before = diff?.fields ?? {};
  return (
    <div className="variable">
      <TextField
        label="description"
        multiline
        value={variable.description}
        before={before.description}
        onCommit={(description) => change({ description })}
      />
      <CheckboxField
        label="for_catalog"
        value={variable.forCatalog}
        before={before.forCatalog}
        onCommit={(forCatalog) => change({ forCatalog })}
      />
      <CheckboxField
        label="for_status"
        value={variable.forStatus}
        before={before.forStatus}
        onCommit={(forStatus) => change({ forStatus })}
      />
      <CheckboxField
        label="update_always"
        value={variable.updateAlways}
        before={before.updateAlways}
        onCommit={(updateAlways) => change({ updateAlways })}
      />
      {variable.defaultEditable ? (
        <>
          <SelectField
            label="default"
            value={fallback?.kind ?? ""}
            before={before["default.kind"]}
            options={KINDS}
            onCommit={(kind) =>
              change({ default: kind === "value" || kind === "expression" ? { kind } : null })
            }
          />
          {fallback && (
            <TextField
              label={fallback.kind === "expression" ? "expression par défaut" : "valeur par défaut"}
              value={fallback.text}
              before={before["default.text"]}
              onCommit={(text) => change({ default: { text } })}
            />
          )}
          {fallback?.kind === "value" && (
            <TextField
              label="type de la valeur"
              value={fallback.type}
              before={before["default.type"]}
              onCommit={(type) => change({ default: { type } })}
            />
          )}
        </>
      ) : (
        <p className="empty">Le &lt;default&gt; a un contenu non géré (lecture seule).</p>
      )}
      <GuardFields guard={variable.guard} diff={diff} onChange={(guard) => change({ guard })} />
      <Raw excerpts={variable.raw} diff={diff?.raw} />
      <div className="actions">
        <ActionButton onClick={() => sendOperation({ type: "deleteVariable", key: variable.key })}>
          Supprimer la variable
        </ActionButton>
      </div>
    </div>
  );
}
