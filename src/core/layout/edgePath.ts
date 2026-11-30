import type { Box, Position } from "./positions";

export interface EdgePath {
  /** Attribut `d` d'un `<path>` SVG. */
  path: string;
  label: Position;
}

/** Écart entre une flèche et la droite qui joint les centres. */
const BEND = 28;
/** Écart supplémentaire entre deux flèches parallèles. */
const PARALLEL_STEP = 36;
/**
 * Position de l'étiquette le long de la flèche, plus près de la source : les
 * étiquettes de deux flèches opposées ou de même cible se gênent moins.
 */
const LABEL_AT = 0.4;
const LOOP_SIZE = 44;
const LOOP_STEP = 52;

const center = (box: Box): Position => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Point où le segment qui va du centre de `box` vers `towards` sort du rectangle. */
function borderPoint(box: Box, towards: Position): Position {
  const from = center(box);
  const dx = towards.x - from.x;
  const dy = towards.y - from.y;
  const scale = 1 / Math.max(Math.abs(dx) / (box.width / 2), Math.abs(dy) / (box.height / 2));
  return Number.isFinite(scale) ? { x: from.x + dx * scale, y: from.y + dy * scale } : from;
}

/** Point à la fraction `t` du segment de `a` à `b` (De Casteljau). */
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
 * Flèche entre deux nœuds, courbée à droite de son sens de parcours : A→B et
 * B→A se séparent. `rank` écarte les flèches parallèles (0, 1, 2…).
 *
 * `bend` déplace l'étiquette, et la flèche passe toujours par elle : la courbe
 * est coupée à l'étiquette, puis ce point et ses deux voisins de contrôle sont
 * décalés. Les deux moitiés restent raccordées sans angle.
 */
export function edgePath(source: Box, target: Box, rank: number, bend?: Position): EdgePath {
  const from = center(source);
  const to = center(target);
  // Centres confondus (nœuds superposés à la main) : direction arbitraire.
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const direction =
    length > 0 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : { x: 1, y: 0 };
  const offset = BEND + rank * PARALLEL_STEP;
  // À l'écran, y descend : la droite d'une direction (x, y) est (-y, x).
  // Le sommet d'une courbe quadratique n'atteint que la moitié de son point de contrôle.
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
  // Les extrémités glissent sur les bords, vers la nouvelle direction de départ et d'arrivée.
  return {
    path: `M ${point(borderPoint(source, before))} Q ${point(before)} ${point(through)} Q ${point(after)} ${point(borderPoint(target, after))}`,
    label: through,
  };
}

/** Boucle d'un état sur lui-même, au coin supérieur droit. Ses extrémités ne bougent pas avec `bend`. */
export function loopPath(box: Box, rank: number, bend?: Position): EdgePath {
  const size = LOOP_SIZE + rank * LOOP_STEP;
  const start = { x: box.x + box.width * 0.75, y: box.y };
  const end = { x: box.x + box.width, y: box.y + box.height / 2 };
  const first = { x: start.x, y: start.y - size };
  const second = { x: end.x + size, y: end.y };

  // Les deux moitiés de la courbe, coupée à l'étiquette.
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
