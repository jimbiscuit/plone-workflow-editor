import { useContext } from "react";
import type { ProblemView } from "../../src/core/validate/rules";
import { pasteActions } from "../../src/core/view/permissions";
import type { EntityRef } from "../../src/core/view/workflowView";
import { ProblemList } from "../Alert";
import { ClipboardContext } from "../clipboard";
import { sendOperation } from "../editing";
import { problemsOf } from "../problems";
import { ActionButton, type PanelProps, type WorkflowPanelProps } from "./common";
import { StatePanel } from "./StatePanel";
import { TransitionPanel } from "./TransitionPanel";
import { WorkflowPanel } from "./WorkflowPanel";

/** La sélection multiple d'états, avec ce qu'on peut y coller. */
function Marked({
  view,
  marked,
  onUnmark,
  onPaths,
}: {
  view: PanelProps["view"];
  marked: string[];
  onUnmark: () => void;
  onPaths: (from: string, to: string) => void;
}) {
  const clipboard = useContext(ClipboardContext);
  const actions = pasteActions(view, clipboard, marked);
  return (
    <div className="marked-states">
      <p>
        <strong>{marked.length} états sélectionnés</strong> : {marked.join(", ")}
      </p>
      {actions.length === 0 && <p className="empty">Copiez des permissions pour les coller sur ces états.</p>}
      <div className="actions">
        {/* Ne modifie rien : proposé même sur un XML invalide. Du premier état choisi vers le second. */}
        {marked.length === 2 && (
          <button type="button" onClick={() => onPaths(marked[0]!, marked[1]!)}>
            Chemins {marked[0]} → {marked[1]}
          </button>
        )}
        {actions.map(({ label, operation }) => (
          <ActionButton key={label} onClick={() => sendOperation(operation)}>
            {label}
          </ActionButton>
        ))}
        <button type="button" className="secondary" onClick={onUnmark}>
          Effacer la sélection
        </button>
      </div>
    </div>
  );
}

/** Panneau de l'entité sélectionnée ; celui du workflow si elle a disparu du XML. */
export function Details({
  selection,
  problems,
  marked,
  onUnmark,
  onPaths,
  createdVariable,
  onVariableShown,
  ...props
}: WorkflowPanelProps & {
  selection: EntityRef;
  problems: ProblemView[];
  marked: string[];
  onUnmark: () => void;
  onPaths: (from: string, to: string) => void;
}) {
  let panel = <WorkflowPanel {...props} createdVariable={createdVariable} onVariableShown={onVariableShown} />;
  let shown: EntityRef = { kind: "workflow" };
  if (selection.kind === "state") {
    const state = props.view.states.find(({ key }) => key === selection.key);
    if (state) {
      panel = <StatePanel {...props} state={state} problems={problems} />;
      shown = selection;
    }
  } else if (selection.kind === "transition") {
    const transition = props.view.transitions.find(({ key }) => key === selection.key);
    if (transition) {
      panel = <TransitionPanel {...props} transition={transition} />;
      shown = selection;
    }
  }
  // La clé remet le défilement en haut quand la sélection change.
  return (
    <aside className="details" key={selection.kind === "workflow" ? "workflow" : `${selection.kind}:${selection.key}`}>
      {marked.length > 1 && <Marked view={props.view} marked={marked} onUnmark={onUnmark} onPaths={onPaths} />}
      <ProblemList problems={problemsOf(problems, shown)} />
      {panel}
    </aside>
  );
}
