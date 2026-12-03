import type { Box, Position } from "./positions";

export interface EdgePath {
  /** `d` attribute of an SVG `<path>`. */
  path: string;
  label: Position;
}

/** Distance between an arrow and the straight line joining the centers. */
const BEND = 28;
/** Additional distance between two parallel arrows. */
const PARALLEL_STEP = 36;
/**
 * Position of the label along the arrow, closer to the source: the labels of two
 * opposite arrows, or of arrows with the same target, get less in each other's way.
 */
const LABEL_AT = 0.4;
const LOOP_SIZE = 44;
const LOOP_STEP = 52;

const center = (box: Box): Position => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Point where the segment from the center of `box` towards `towards` leaves the rectangle. */
function borderPoint(box: Box, towards: Position): Position {
  const from = center(box);
  const dx = towards.x - from.x;
  const dy = towards.y - from.y;
  const scale = 1 / Math.max(Math.abs(dx) / (box.width / 2), Math.abs(dy) / (box.height / 2));
  return Number.isFinite(scale) ? { x: from.x + dx * scale, y: from.y + dy * scale } : from;
}

/** Point at fraction `t` of the segment from `a` to `b` (De Casteljau). */
const between = (a: Position, b: Position, t: number): Position => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const shift = (at: Position, by: Position): Position => ({ x: at.x + by.x, y: at.y + by.y });
const isBent = (bend: Position | undefined): bend is Position =>
  bend !== undefined && (bend.x !== 0 || bend.y !== 0);

const round = (value: number) => Math.round(value * 10) / 10;
const point = ({ x, y }: Position) => `${round(x)} ${round(y)}`;

/**
 * Arrow between two nodes, curved to the right of its direction of travel: A→B
 * and B→A separate. `rank` spreads parallel arrows apart (0, 1, 2…).
 *
 * `bend` moves the label, and the arrow always goes through it: the curve is cut
 * at the label, then this point and its two neighboring control points are
 * shifted. Both halves stay joined without an angle.
 */
export function edgePath(source: Box, target: Box, rank: number, bend?: Position): EdgePath {
  const from = center(source);
  const to = center(target);
  // Coinciding centers (nodes stacked by hand): arbitrary direction.
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const direction =
    length > 0 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : { x: 1, y: 0 };
  const offset = BEND + rank * PARALLEL_STEP;
  // On screen, y goes down: the right of a direction (x, y) is (-y, x).
  // The top of a quadratic curve only reaches half of its control point.
  const control = {
    x: (from.x + to.x) / 2 - direction.y * offset * 2,
    y: (from.y + to.y) / 2 + direction.x * offset * 2,
  };
  const start = borderPoint(source, control);
  const end = borderPoint(target, control);
  const first = between(start, control, LABEL_AT);
  const second = between(control, end, LABEL_AT);
  const label = between(first, second, LABEL_AT);
  if (!isBent(bend)) {
    return { path: `M ${point(start)} Q ${point(control)} ${point(end)}`, label };
  }

  const [before, through, after] = [first, label, second].map((at) => shift(at, bend)) as [Position, Position, Position];
  // The ends slide along the borders, towards the new departure and arrival directions.
  return {
    path: `M ${point(borderPoint(source, before))} Q ${point(before)} ${point(through)} Q ${point(after)} ${point(borderPoint(target, after))}`,
    label: through,
  };
}

/** Loop of a state onto itself, at the top right corner. Its ends do not move with `bend`. */
export function loopPath(box: Box, rank: number, bend?: Position): EdgePath {
  const size = LOOP_SIZE + rank * LOOP_STEP;
  const start = { x: box.x + box.width * 0.75, y: box.y };
  const end = { x: box.x + box.width, y: box.y + box.height / 2 };
  const first = { x: start.x, y: start.y - size };
  const second = { x: end.x + size, y: end.y };

  // The two halves of the curve, cut at the label.
  const [a, b, c] = [between(start, first, 0.5), between(first, second, 0.5), between(second, end, 0.5)];
  const [ab, bc] = [between(a, b, 0.5), between(b, c, 0.5)];
  const label = between(ab, bc, 0.5);
  if (!isBent(bend)) {
    return { path: `M ${point(start)} C ${point(first)}, ${point(second)}, ${point(end)}`, label };
  }

  const [before, through, after] = [ab, label, bc].map((at) => shift(at, bend)) as [Position, Position, Position];
  return {
    path: `M ${point(start)} C ${point(a)}, ${point(before)}, ${point(through)} C ${point(after)}, ${point(c)}, ${point(end)}`,
    label: through,
  };
}
