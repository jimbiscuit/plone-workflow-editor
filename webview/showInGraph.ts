import { createContext } from "react";
import type { EntityRef } from "../src/core/view/workflowView";

/** Opens the graph, framed on a state or a transition. */
export const ShowInGraphContext = createContext<(ref: EntityRef) => void>(() => {});
