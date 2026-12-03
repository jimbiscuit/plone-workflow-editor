import type { WorkflowView } from "../../src/core/view/workflowView";
import type { Option } from "./fields";

/** The states a reference can designate: each id once. */
export const stateOptions = (view: WorkflowView): Option[] =>
  [...new Set(view.states.map(({ id }) => id))].map((id) => ({ value: id, label: id }));
