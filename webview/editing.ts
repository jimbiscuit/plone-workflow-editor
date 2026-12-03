import { placeNodes, type Positions } from "../src/core/layout/positions";
import type { OperationRequest } from "../src/core/protocol";
import { NODE_SIZE } from "./graphElements";
import { postMessage } from "./vscodeApi";

/** Horizontal gap between a state and its copy. */
const BESIDE = 40;

export const sendOperation = (request: OperationRequest): void => postMessage({ type: "op", request });

/** Positions of the displayed nodes, kept up to date by the graph. */
let displayed: Positions = {};

export function setDisplayedPositions(positions: Positions): void {
  displayed = positions;
}

/** Duplication request, with a free spot next to the source for the copy. */
export function duplicateRequest(key: string): OperationRequest {
  const source = displayed[key];
  if (!source) {
    return { type: "duplicateState", key };
  }
  // No node key starts with a null character.
  const copy = "\0copie";
  const sizes = Object.fromEntries([...Object.keys(displayed), copy].map((node) => [node, NODE_SIZE]));
  const wanted = { x: source.x + NODE_SIZE.width + BESIDE, y: source.y };
  return { type: "duplicateState", key, position: placeNodes(displayed, { [copy]: wanted }, sizes)[copy] };
}
