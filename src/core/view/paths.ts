import type { WorkflowView } from "./workflowView";

// The paths between two states, based on the arrows of the graph only: guards are not evaluated.
// A path is a sequence of states without repetition.

/** Beyond this, only the shortest paths are listed. */
export const PATH_LIMIT = 250;

export interface PathHop {
  source: string;
  target: string;
  /** All the parallel arrows of this step. */
  edgeKeys: string[];
}

export interface StatePath {
  /** Identifies the sequence of states: stable as long as it exists. */
  key: string;
  /** State keys, from source to destination. */
  states: string[];
  hops: PathHop[];
}

export interface PathSearch {
  /** Number of steps of the shortest path; `null` if there is none. */
  distance: number | null;
  /** The arrows and states of all shortest paths, even those the limit leaves out. */
  shortestEdgeKeys: string[];
  shortestStates: string[];
  /** By increasing length, then in the order of the states in the file. */
  paths: StatePath[];
  truncated: boolean;
}

type PathView = Pick<WorkflowView, "states" | "edges">;

/** The successors of each state, designated by its rank, with the arrows leading there. */
type Graph = Map<number, string[]>[];

const NOTHING: PathSearch = {
  distance: null,
  shortestEdgeKeys: [],
  shortestStates: [],
  paths: [],
  truncated: false,
};

export function findPaths(view: PathView, from: string, to: string, limit = PATH_LIMIT): PathSearch {
  const keys = view.states.map(({ key }) => key);
  const ranks = new Map(keys.map((key, rank) => [key, rank]));
  const start = ranks.get(from);
  const goal = ranks.get(to);
  if (start === undefined || goal === undefined || start === goal) {
    return NOTHING;
  }
  const graph = graphOf(view, ranks);

  // One more than the limit, to know whether the list is complete.
  const found = shortestPaths(graph, start, goal, limit + 1);
  if (found.length === 0) {
    return NOTHING;
  }
  const distance = found[0]!.length - 1;

  // An arrow is on a shortest path if the distances from both sides add up.
  const fromStart = distances(graph, start);
  const toGoal = distances(reversed(graph), goal);
  const shortestEdgeKeys: string[] = [];
  const onShortest = new Set<number>();
  graph.forEach((successors, source) => {
    for (const [target, edgeKeys] of successors) {
      if ((fromStart[source] ?? Infinity) + 1 + (toGoal[target] ?? Infinity) === distance) {
        shortestEdgeKeys.push(...edgeKeys);
        onShortest.add(source).add(target);
      }
    }
  });

  return {
    distance,
    shortestEdgeKeys,
    shortestStates: [...onShortest].sort((a, b) => a - b).map((rank) => keys[rank]!),
    paths: found.slice(0, limit).map((path) => {
      const states = path.map((rank) => keys[rank]!);
      return {
        key: JSON.stringify(states),
        states,
        hops: path.slice(1).map((target, at) => ({
          source: states[at]!,
          target: states[at + 1]!,
          edgeKeys: graph[path[at]!]!.get(target)!,
        })),
      };
    }),
    truncated: found.length > limit,
  };
}

/** Successors are sorted by rank: this makes the breadth-first traversal deterministic. */
function graphOf(view: PathView, ranks: Map<string, number>): Graph {
  const found: Graph = view.states.map(() => new Map<number, string[]>());
  for (const { key, source, target } of view.edges) {
    const a = ranks.get(source);
    const b = ranks.get(target);
    // Loops and arrows towards a ghost node are left out.
    if (a !== undefined && b !== undefined && a !== b) {
      const edgeKeys = found[a]!.get(b);
      if (edgeKeys) {
        edgeKeys.push(key);
      } else {
        found[a]!.set(b, [key]);
      }
    }
  }
  return found.map((successors) => new Map([...successors].sort(([a], [b]) => a - b)));
}

function reversed(graph: Graph): Graph {
  const found: Graph = graph.map(() => new Map<number, string[]>());
  graph.forEach((successors, source) => {
    for (const [target, edgeKeys] of successors) {
      found[target]!.set(source, edgeKeys);
    }
  });
  return found;
}

/** Number of steps from `start`; `undefined` for an unreachable state. */
function distances(graph: Graph, start: number): (number | undefined)[] {
  const found: (number | undefined)[] = graph.map(() => undefined);
  found[start] = 0;
  const queue = [start];
  for (let at = 0; at < queue.length; at++) {
    const source = queue[at]!;
    for (const target of graph[source]!.keys()) {
      if (found[target] === undefined) {
        found[target] = found[source]! + 1;
        queue.push(target);
      }
    }
  }
  return found;
}

/**
 * The shortest path that avoids the `avoided` states and does not start with any
 * of the `skipped` steps. Among ties, the first one in rank order.
 */
function shortestPath(
  graph: Graph,
  start: number,
  goal: number,
  avoided: ReadonlySet<number>,
  skipped: ReadonlySet<number>,
): number[] | undefined {
  const parents = new Map<number, number>([[start, start]]);
  const queue = [start];
  for (let at = 0; at < queue.length; at++) {
    const source = queue[at]!;
    for (const target of graph[source]!.keys()) {
      if (parents.has(target) || avoided.has(target) || (source === start && skipped.has(target))) {
        continue;
      }
      parents.set(target, source);
      if (target === goal) {
        const path = [goal];
        while (path[0] !== start) {
          path.unshift(parents.get(path[0]!)!);
        }
        return path;
      }
      queue.push(target);
    }
  }
  return undefined;
}

const compare = (a: number[], b: number[]): number => {
  if (a.length !== b.length) {
    return a.length - b.length;
  }
  const at = a.findIndex((rank, index) => rank !== b[index]);
  return at < 0 ? 0 : a[at]! - b[at]!;
};

/**
 * The first `count` paths without repetition, using Yen's algorithm. Unlike a
 * limited depth-first traversal, it does not get lost in the dead ends of a dense
 * graph, and the paths left out by the limit are always the longest ones.
 */
function shortestPaths(graph: Graph, start: number, goal: number, count: number): number[][] {
  const first = shortestPath(graph, start, goal, new Set(), new Set());
  if (!first) {
    return [];
  }
  const found = [first];
  const candidates: number[][] = [];
  const seen = new Set([first.join()]);
  while (found.length < count) {
    const previous = found[found.length - 1]!;
    // Each new path leaves the previous one at one of its states.
    for (let at = 0; at < previous.length - 1; at++) {
      const root = previous.slice(0, at);
      const spur = previous[at]!;
      const skipped = new Set(
        found.filter((path) => previous.slice(0, at + 1).every((rank, i) => path[i] === rank)).map((p) => p[at + 1]!),
      );
      const rest = shortestPath(graph, spur, goal, new Set(root), skipped);
      if (rest) {
        const candidate = [...root, ...rest];
        const identity = candidate.join();
        if (!seen.has(identity)) {
          seen.add(identity);
          candidates.push(candidate);
        }
      }
    }
    if (candidates.length === 0) {
      break;
    }
    let best = 0;
    for (let at = 1; at < candidates.length; at++) {
      if (compare(candidates[at]!, candidates[best]!) < 0) {
        best = at;
      }
    }
    found.push(candidates.splice(best, 1)[0]!);
  }
  return found;
}

export interface PathEmphasis {
  /** Highlighted arrows: the chosen path, or failing that all the shortest ones. */
  strong: Set<string>;
  /** Arrows of the other paths. */
  normal: Set<string>;
  /** The states not to be dimmed. */
  states: Set<string>;
}

/** An unknown path key counts as no choice. */
export function pathEmphasis(search: PathSearch, selected: string | null): PathEmphasis {
  const chosen = search.paths.find(({ key }) => key === selected);
  const strong = new Set(chosen ? chosen.hops.flatMap((hop) => hop.edgeKeys) : search.shortestEdgeKeys);
  const all = [...search.shortestEdgeKeys, ...search.paths.flatMap((path) => path.hops.flatMap((h) => h.edgeKeys))];
  return {
    strong,
    normal: new Set(all.filter((key) => !strong.has(key))),
    states: new Set([...search.shortestStates, ...search.paths.flatMap((path) => path.states)]),
  };
}
