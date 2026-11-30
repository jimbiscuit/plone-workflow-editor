import { type ReactNode, useContext } from "react";
import type { EntityDiff, RawDiff } from "../../src/core/diff/types";
import type { GuardChanges } from "../../src/core/edit/operations";
import type { EntityRef, GuardView, WorkflowView } from "../../src/core/view/workflowView";
import { ChangeMark, EntityMark } from "../ChangeMark";
import { ShowInGraphContext } from "../showInGraph";
import { postMessage } from "../vscodeApi";
import { FormContext, ListField, TextField } from "./fields";

export interface PanelProps {
  view: WorkflowView;
  onSelect: (ref: EntityRef) => void;
}

export interface WorkflowPanelProps extends PanelProps {
  /** Clé d'une variable à montrer, une seule fois. */
  createdVariable: string | null;
  onVariableShown: () => void;
}

/** `children` : les boutons d'action de l'entité. */
export function PanelHeader({
  kind,
  name,
  xml,
  change,
  children,
}: {
  kind: string;
  name: string;
  xml: EntityRef;
  change?: EntityDiff | null;
  children?: ReactNode;
}) {
  const showInGraph = useContext(ShowInGraphContext);
  return (
    <div className="panel-header">
      <span className="panel-kind">{kind}</span>
      <h2>
        {name} {change && <EntityMark diff={change} />}
      </h2>
      {change?.renamedFrom != null && <p className="empty">Renommé (avant : {change.renamedFrom})</p>}
      <div className="actions">
        {children}
        {/* Ne modifie rien : proposé même sur un XML invalide. */}
        {xml.kind !== "workflow" && (
          <button type="button" className="secondary" onClick={() => showInGraph(xml)}>
            Voir dans le graphe
          </button>
        )}
        <button type="button" className="secondary" onClick={() => postMessage({ type: "revealInXml", ref: xml })}>
          Voir dans le XML
        </button>
      </div>
    </div>
  );
}

/** Bouton d'édition, désactivé quand le XML est invalide. */
export function ActionButton({
  onClick,
  disabled = false,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const form = useContext(FormContext);
  return (
    <button type="button" disabled={form.disabled || disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export const yesNo = (value: boolean) => (value ? "oui" : "non");

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** Liste de valeurs, doublons compris. */
export function Values({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="empty">—</span>;
  }
  return (
    <ul className="values">
      {values.map((value, index) => (
        <li key={index}>{value}</li>
      ))}
    </ul>
  );
}

/** Éléments non gérés, affichés tels qu'écrits dans le XML. */
export function Raw({
  excerpts,
  diff,
  title = "Autres éléments (lecture seule)",
}: {
  excerpts: string[];
  diff?: RawDiff;
  title?: string;
}) {
  const removed = diff?.removed ?? [];
  if (excerpts.length === 0 && removed.length === 0) {
    return null;
  }
  return (
    <Section title={title}>
      {excerpts.map((excerpt, index) =>
        diff?.added.includes(index) ? (
          <div className="change-bar added" key={index}>
            <ChangeMark kind="added" />
            <pre>{excerpt}</pre>
          </div>
        ) : (
          <pre key={index}>{excerpt}</pre>
        ),
      )}
      {removed.map((excerpt, index) => (
        <div className="change-bar deleted" key={index}>
          <ChangeMark kind="deleted" />
          <pre className="removed-text">{excerpt}</pre>
        </div>
      ))}
    </Section>
  );
}

/** Guard complet. Sans `<guard>`, la première valeur saisie le crée. */
export function GuardFields({
  guard,
  diff,
  onChange,
}: {
  guard: GuardView | null;
  /** Celle de la transition ou de la variable qui porte le guard. */
  diff?: EntityDiff;
  onChange: (changes: GuardChanges) => void;
}) {
  return (
    <>
      <ListField
        label="guard-permission"
        values={guard?.permissions ?? []}
        diff={diff?.lists["guard.permissions"]}
        onCommit={(permissions) => onChange({ permissions })}
      />
      <ListField
        label="guard-role"
        values={guard?.roles ?? []}
        diff={diff?.lists["guard.roles"]}
        onCommit={(roles) => onChange({ roles })}
      />
      <ListField
        label="guard-group"
        values={guard?.groups ?? []}
        diff={diff?.lists["guard.groups"]}
        onCommit={(groups) => onChange({ groups })}
      />
      <TextField
        label="guard-expression"
        multiline
        value={guard?.expression ?? ""}
        before={diff?.fields["guard.expression"]}
        onCommit={(expression) => onChange({ expression })}
      />
      <Raw excerpts={guard?.raw ?? []} diff={diff?.guardRaw} />
    </>
  );
}
