export interface Position {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Box extends Position, Size {}

/**
 * Positions des nœuds, indexées par leur clé, et décalages des capsules des
 * flèches déviées, indexés par `bendKey`.
 */
export type Positions = Record<string, Position>;

/** Aucune clé de nœud ne commence ainsi, en pratique. */
const BEND_PREFIX = ">";

/** Clé du décalage d'une capsule par rapport à sa place sur la flèche droite. */
export const bendKey = (edgeKey: string): string => `${BEND_PREFIX}${edgeKey}`;

const GAP = 24;
const ORIGIN: Position = { x: 0, y: 0 };

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Position de chaque nœud de `sizes`. Les positions connues sont prioritaires ;
 * les autres nœuds prennent la position calculée, descendue tant qu'elle
 * recouvre un nœud déjà placé.
 */
export function placeNodes(known: Positions, computed: Positions, sizes: Record<string, Size>): Positions {
  const placed = new Map<string, Box>();
  const missing: [string, Size][] = [];

  for (const [key, size] of Object.entries(sizes)) {
    const position = own(known, key);
    if (position) {
      placed.set(key, { ...size, x: position.x, y: position.y });
    } else {
      missing.push([key, size]);
    }
  }

  for (const [key, size] of missing) {
    const box: Box = { ...size, ...(own(computed, key) ?? ORIGIN) };
    let blocker: Box | undefined;
    while ((blocker = [...placed.values()].find((other) => overlaps(box, other)))) {
      box.y = blocker.y + blocker.height + GAP;
    }
    placed.set(key, box);
  }

  return Object.fromEntries(Object.keys(sizes).map((key) => [key, pick(placed.get(key)!)]));
}

const pick = ({ x, y }: Position): Position => ({ x, y });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isPositions(value: unknown): value is Positions {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (position) => isRecord(position) && Number.isFinite(position.x) && Number.isFinite(position.y),
    )
  );
}

/**
 * Contenu d'un `definition.layout.json`, ou `undefined` s'il est illisible :
 * l'appelant ne doit alors pas l'écraser.
 */
export function parseLayoutFile(text: string): Positions | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(data) || data.version !== 1 || !isPositions(data.nodes)) {
    return undefined;
  }
  // Absente tant qu'aucune flèche n'est déviée.
  const edges = data.edges === undefined ? {} : data.edges;
  if (!isPositions(edges)) {
    return undefined;
  }
  const bends = Object.entries(edges).map(([key, bend]) => [bendKey(key), bend] as const);
  return { ...data.nodes, ...Object.fromEntries(bends) };
}

/**
 * Une ligne par nœud ou par flèche déviée, clés triées et coordonnées entières :
 * les diffs restent stables. Une flèche redressée disparaît du fichier.
 */
export function serializeLayout(positions: Positions): string {
  const nodes: Positions = {};
  const edges: Positions = {};
  for (const [key, position] of Object.entries(positions)) {
    if (!key.startsWith(BEND_PREFIX)) {
      nodes[key] = position;
    } else if (Math.round(position.x) !== 0 || Math.round(position.y) !== 0) {
      edges[key.slice(BEND_PREFIX.length)] = position;
    }
  }
  const sections = [`  "nodes": ${serializeEntries(nodes)}`];
  if (Object.keys(edges).length > 0) {
    sections.push(`  "edges": ${serializeEntries(edges)}`);
  }
  return `{\n  "version": 1,\n${sections.join(",\n")}\n}\n`;
}

function serializeEntries(positions: Positions): string {
  const lines = Object.keys(positions)
    .sort()
    .map((key) => {
      const { x, y } = positions[key]!;
      return `    ${JSON.stringify(key)}: { "x": ${Math.round(x)}, "y": ${Math.round(y)} }`;
    });
  return lines.length > 0 ? `{\n${lines.join(",\n")}\n  }` : "{}";
}
