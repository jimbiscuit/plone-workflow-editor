import type { WorkflowView } from "./workflowView";

// Les chemins entre deux états, d'après les seules flèches du graphe : les gardes ne sont pas évalués.
// Un chemin est une suite d'états sans répétition.

/** Au-delà, seuls les chemins les plus courts sont listés. */
export const PATH_LIMIT = 250;

export interface PathHop {
  source: string;
  target: string;
  /** Toutes les flèches parallèles de cette étape. */
  edgeKeys: string[];
}

export interface StatePath {
  /** Identifie la suite d'états : stable tant qu'elle existe. */
  key: string;
  /** Clés d'état, de la source à la destination. */
  states: string[];
  hops: PathHop[];
}

export interface PathSearch {
  /** Nombre d'étapes du plus court chemin ; `null` s'il n'y en a aucun. */
  distance: number | null;
  /** Les flèches et les états de tous les plus courts chemins, même ceux que la limite écarte. */
  shortestEdgeKeys: string[];
  shortestStates: string[];
  /** Par longueur croissante, puis dans l'ordre des états du fichier. */
  paths: StatePath[];
  truncated: boolean;
}

type PathView = Pick<WorkflowView, "states" | "edges">;

/** Les successeurs de chaque état, désigné par son rang, avec les flèches qui y mènent. */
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

  // Un de plus que la limite, pour savoir si la liste est complète.
  const found = shortestPaths(graph, start, goal, limit + 1);
  if (found.length === 0) {
    return NOTHING;
  }
  const distance = found[0]!.length - 1;

  // Une flèche est sur un plus court chemin si les distances des deux côtés s'additionnent.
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

/** Les successeurs sont rangés par rang : le parcours en largeur en devient déterministe. */
function graphOf(view: PathView, ranks: Map<string, number>): Graph {
  const found: Graph = view.states.map(() => new Map<number, string[]>());
  for (const { key, source, target } of view.edges) {
    const a = ranks.get(source);
    const b = ranks.get(target);
    // Sont écartées les boucles et les flèches vers un nœud fantôme.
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

/** Nombre d'étapes depuis `start` ; `undefined` pour un état hors d'atteinte. */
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
 * Le plus court chemin qui évite les états de `avoided` et ne commence par aucune
 * étape de `skipped`. Entre ex æquo, le premier dans l'ordre des rangs.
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
 * Les `count` premiers chemins sans répétition, par l'algorithme de Yen. Contrairement
 * à un parcours en profondeur limité, il ne s'égare pas dans les impasses d'un graphe
 * dense et les chemins écartés par la limite sont toujours les plus longs.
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
    // Chaque nouveau chemin quitte le précédent à l'un de ses états.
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
  /** Flèches renforcées : le chemin choisi, ou à défaut tous les plus courts. */
  strong: Set<string>;
  /** Flèches des autres chemins. */
  normal: Set<string>;
  /** Les états à ne pas estomper. */
  states: Set<string>;
}

/** Une clé de chemin inconnue vaut une absence de choix. */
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
