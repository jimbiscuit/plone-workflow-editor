import { createContext } from "react";
import type { EntityRef } from "../src/core/view/workflowView";

/** Ouvre le graphe, cadré sur un état ou une transition. */
export const ShowInGraphContext = createContext<(ref: EntityRef) => void>(() => {});
