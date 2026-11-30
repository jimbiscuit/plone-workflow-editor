import { useContext } from "react";
import { interleave } from "../src/core/diff/display";
import type { ProblemView } from "../src/core/validate/rules";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { AlertIcon } from "./Alert";
import { ChangesContext, EntityMark, RemovedRow } from "./ChangeMark";
import { alertOf, problemsOf } from "./problems";

interface Props {
  view: WorkflowView;
  problems: ProblemView[];
  selection: EntityRef;
  onSelect: (ref: EntityRef) => void;
}

/** Transitions qu'aucune flèche ne montre : on ne les atteint que par cette liste. */
export function OrphanList({ view, problems, selection, onSelect }: Props) {
  const orphans = view.transitions.filter(({ key }) => view.orphanTransitionKeys.includes(key));
  const changes = useContext(ChangesContext);
  const shown = interleave(
    orphans.map(({ key }) => key),
    changes?.deleted.transitions.filter(({ orphan }) => orphan) ?? [],
    ({ key }) => key,
  );
  const alert = (ref: EntityRef) => {
    const found = alertOf(problemsOf(problems, ref));
    return found && <AlertIcon alert={found} />;
  };
  return (
    <aside className="orphans">
      <button
        type="button"
        className={selection.kind === "workflow" ? "item selected" : "item"}
        onClick={() => onSelect({ kind: "workflow" })}
      >
        Workflow {changes?.workflow && <EntityMark diff={changes.workflow} />} {alert({ kind: "workflow" })}
      </button>
      <h2>Transitions orphelines ({orphans.length})</h2>
      {shown.length === 0 && <p className="empty">Aucune</p>}
      <ul>
        {shown.map((entry) => {
          if (entry.deleted) {
            return (
              <li key={`-${entry.key}`}>
                <RemovedRow>{entry.item.id}</RemovedRow>
              </li>
            );
          }
          const { key, id } = orphans.find((orphan) => orphan.key === entry.key)!;
          const changed = changes?.transitions[key];
          return (
            <li key={key} className={changed && `change-bar ${changed.kind}`}>
              <button
                type="button"
                className={selection.kind === "transition" && selection.key === key ? "item selected" : "item"}
                onClick={() => onSelect({ kind: "transition", key })}
              >
                {id}
                {key !== id && " (doublon)"} {changed && <EntityMark diff={changed} />}{" "}
                {alert({ kind: "transition", key })}
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
