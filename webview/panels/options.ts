import type { WorkflowView } from "../../src/core/view/workflowView";
import type { Option } from "./fields";

/** Les états qu'une référence peut désigner : une fois chaque identifiant. */
export const stateOptions = (view: WorkflowView): Option[] =>
  [...new Set(view.states.map(({ id }) => id))].map((id) => ({ value: id, label: id }));
