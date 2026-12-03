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
  /** Key of a variable to show, only once. */
  createdVariable: string | null;
  onVariableShown: () => void;
}

/** `children`: the action buttons of the entity. */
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
      {change?.renamedFrom != null && <p className="empty">Renamed (previously: {change.renamedFrom})</p>}
      <div className="actions">
        {children}
        {/* Modifies nothing: offered even on invalid XML. */}
        {xml.kind !== "workflow" && (
          <button type="button" className="secondary" onClick={() => showInGraph(xml)}>
            Show in the graph
          </button>
        )}
        <button type="button" className="secondary" onClick={() => postMessage({ type: "revealInXml", ref: xml })}>
          Show in the XML
        </button>
      </div>
    </div>
  );
}

/** Edit button, disabled when the XML is invalid. */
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

export const yesNo = (value: boolean) => (value ? "yes" : "no");

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** List of values, duplicates included. */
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

/** Unmanaged elements, displayed as written in the XML. */
export function Raw({
  excerpts,
  diff,
  title = "Other elements (read-only)",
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

/** Full guard. Without a `<guard>`, the first value typed creates it. */
export function GuardFields({
  guard,
  diff,
  onChange,
}: {
  guard: GuardView | null;
  /** That of the transition or variable holding the guard. */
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
