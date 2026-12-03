// “Bundled” version: without a web worker, which the webview CSP would forbid.
import ELK from "elkjs/lib/elk.bundled.js";
import type { Positions } from "../src/core/layout/positions";
import type { WorkflowView } from "../src/core/view/workflowView";
import { NODE_SIZE } from "./graphElements";

const elk = new ELK();

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  // The spacing leaves room for the arrow labels.
  "elk.spacing.nodeNode": "140",
  "elk.layered.spacing.nodeNodeBetweenLayers": "150",
  // Workflows are full of cycles: a depth-first traversal from the first node (the
  // initial state) keeps a top-to-bottom reading direction.
  "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
};

/** Automatic layout of all the nodes of the graph. */
export async function layoutWithElk(view: WorkflowView): Promise<Positions> {
  const keys = [...view.states, ...view.ghosts].map(({ key }) => key);
  const initial = view.initialStateKey;
  const ordered = initial === null ? keys : [initial, ...keys.filter((key) => key !== initial)];

  const graph = await elk.layout({
    id: "root",
    layoutOptions: OPTIONS,
    children: ordered.map((id) => ({ id, ...NODE_SIZE })),
    edges: view.edges.map((edge, index) => ({
      id: `edge-${index}`,
      sources: [edge.source],
      targets: [edge.target],
    })),
  });
  return Object.fromEntries((graph.children ?? []).map(({ id, x = 0, y = 0 }) => [id, { x, y }]));
}
