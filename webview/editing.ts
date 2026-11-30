import { placeNodes, type Positions } from "../src/core/layout/positions";
import type { OperationRequest } from "../src/core/protocol";
import { NODE_SIZE } from "./graphElements";
import { postMessage } from "./vscodeApi";

/** Écart horizontal entre un état et sa copie. */
const BESIDE = 40;

export const sendOperation = (request: OperationRequest): void => postMessage({ type: "op", request });

/** Positions des nœuds affichés, tenues à jour par le graphe. */
let displayed: Positions = {};

export function setDisplayedPositions(positions: Positions): void {
  displayed = positions;
}

/** Demande de duplication, avec une place libre à côté de la source pour la copie. */
export function duplicateRequest(key: string): OperationRequest {
  const source = displayed[key];
  if (!source) {
    return { type: "duplicateState", key };
  }
  // Aucune clé de nœud ne commence par un caractère nul.
  const copy = "\0copie";
  const sizes = Object.fromEntries([...Object.keys(displayed), copy].map((node) => [node, NODE_SIZE]));
  const wanted = { x: source.x + NODE_SIZE.width + BESIDE, y: source.y };
  return { type: "duplicateState", key, position: placeNodes(displayed, { [copy]: wanted }, sizes)[copy] };
}
