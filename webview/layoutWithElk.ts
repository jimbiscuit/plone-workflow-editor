// Version « bundled » : sans web worker, que la CSP de la webview interdirait.
import ELK from "elkjs/lib/elk.bundled.js";
import type { Positions } from "../src/core/layout/positions";
import type { WorkflowView } from "../src/core/view/workflowView";
import { NODE_SIZE } from "./graphElements";

const elk = new ELK();

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  // L'écart laisse leur place aux étiquettes des flèches.
  "elk.spacing.nodeNode": "140",
  "elk.layered.spacing.nodeNodeBetweenLayers": "150",
  // Les workflows sont pleins de cycles : un parcours en profondeur depuis le
  // premier nœud (l'état initial) garde un sens de lecture de haut en bas.
  "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
};

/** Disposition automatique de tous les nœuds du graphe. */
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
