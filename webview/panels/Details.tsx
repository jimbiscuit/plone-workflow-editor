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

/** The multiple selection of states, with what can be pasted onto it. */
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
        <strong>{marked.length} states selected</strong>: {marked.join(", ")}
      </p>
      {actions.length === 0 && <p className="empty">Copy permissions to paste them onto these states.</p>}
      <div className="actions">
        {/* Modifies nothing: offered even on invalid XML. From the first chosen state to the second. */}
        {marked.length === 2 && (
          <button type="button" onClick={() => onPaths(marked[0]!, marked[1]!)}>
            Paths {marked[0]} → {marked[1]}
          </button>
        )}
        {actions.map(({ label, operation }) => (
          <ActionButton key={label} onClick={() => sendOperation(operation)}>
            {label}
          </ActionButton>
        ))}
        <button type="button" className="secondary" onClick={onUnmark}>
          Clear selection
        </button>
      </div>
    </div>
  );
}

/** Panel of the selected entity; that of the workflow if it is gone from the XML. */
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
  // The key brings the scroll back to the top when the selection changes.
  return (
    <aside className="details" key={selection.kind === "workflow" ? "workflow" : `${selection.kind}:${selection.key}`}>
      {marked.length > 1 && <Marked view={props.view} marked={marked} onUnmark={onUnmark} onPaths={onPaths} />}
      <ProblemList problems={problemsOf(problems, shown)} />
      {panel}
    </aside>
  );
}
