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
 * Positions of the nodes, indexed by their key, and offsets of the capsules of
 * bent arrows, indexed by `bendKey`.
 */
export type Positions = Record<string, Position>;

/** In practice, no node key starts like this. */
const BEND_PREFIX = ">";

/** Key of the offset of a capsule from its place on the straight arrow. */
export const bendKey = (edgeKey: string): string => `${BEND_PREFIX}${edgeKey}`;

const GAP = 24;
const ORIGIN: Position = { x: 0, y: 0 };

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Position of each node in `sizes`. Known positions take precedence; the other
 * nodes take the computed position, moved down as long as it overlaps a node
 * already placed.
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
 * Content of a `definition.layout.json`, or `undefined` if it is unreadable: the
 * caller must then not overwrite it.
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
  // Absent as long as no arrow is bent.
  const edges = data.edges === undefined ? {} : data.edges;
  if (!isPositions(edges)) {
    return undefined;
  }
  const bends = Object.entries(edges).map(([key, bend]) => [bendKey(key), bend] as const);
  return { ...data.nodes, ...Object.fromEntries(bends) };
}

/**
 * One line per node or bent arrow, sorted keys and integer coordinates: diffs
 * stay stable. A straightened arrow disappears from the file.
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
