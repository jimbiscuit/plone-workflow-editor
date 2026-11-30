import { describe, expect, it } from "vitest";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { findPaths, pathEmphasis, type PathSearch } from "../../src/core/view/paths";
import { buildView, type WorkflowView } from "../../src/core/view/workflowView";
import { fixtureFiles, load } from "./helpers";

/** Un graphe écrit en flèches « a>b » ; la clé d'une flèche est ce texte, numéroté s'il se répète. */
function graph(states: string, ...arrows: string[]): Pick<WorkflowView, "states" | "edges"> {
  const seen = new Map<string, number>();
  return {
    states: states.split(" ").map((key) => ({ key, id: key, title: "", description: "", permissionMaps: [], raw: [] })),
    edges: arrows.map((arrow) => {
      const [source, target] = arrow.split(">") as [string, string];
      const count = (seen.get(arrow) ?? 0) + 1;
      seen.set(arrow, count);
      const key = count > 1 ? `${arrow}#${count}` : arrow;
      return { key, source, target, transitionId: key, transitionKey: key, expression: null };
    }),
  };
}

const chains = (search: PathSearch) => search.paths.map(({ states }) => states.join(" "));
const sorted = (values: Iterable<string>) => [...values].sort();

describe("findPaths", () => {
  it("suit une chaîne, dans le seul sens des flèches", () => {
    const view = graph("a b c", "a>b", "b>c");
    const search = findPaths(view, "a", "c");
    expect(search).toMatchObject({ distance: 2, truncated: false });
    expect(chains(search)).toEqual(["a b c"]);
    expect(search.paths[0]!.hops).toEqual([
      { source: "a", target: "b", edgeKeys: ["a>b"] },
      { source: "b", target: "c", edgeKeys: ["b>c"] },
    ]);
    expect(findPaths(view, "c", "a")).toMatchObject({ distance: null, paths: [], truncated: false });
  });

  it("classe par longueur, puis dans l'ordre des états, et réunit tous les plus courts", () => {
    const view = graph("a b c d e", "a>c", "c>e", "a>b", "b>d", "d>e", "a>d", "b>e");
    const search = findPaths(view, "a", "e");
    expect(chains(search)).toEqual(["a b e", "a c e", "a d e", "a b d e"]);
    expect(search.distance).toBe(2);
    expect(sorted(search.shortestEdgeKeys)).toEqual(sorted(["a>b", "b>e", "a>c", "c>e", "a>d", "d>e"]));
    expect(search.shortestStates).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("groupe les flèches parallèles d'une étape en un seul chemin", () => {
    const search = findPaths(graph("a b", "a>b", "a>b"), "a", "b");
    expect(chains(search)).toEqual(["a b"]);
    expect(search.paths[0]!.hops[0]!.edgeKeys).toEqual(["a>b", "a>b#2"]);
    expect(search.shortestEdgeKeys).toEqual(["a>b", "a>b#2"]);
  });

  it("ignore les boucles, les cycles et les flèches vers un fantôme", () => {
    const view = graph("a b c", "a>a", "a>b", "b>a", "b>c", "c>b", "a>?state:x");
    expect(chains(findPaths(view, "a", "c"))).toEqual(["a b c"]);
  });

  it("ne trouve rien entre un état et lui-même, ou pour une clé inconnue", () => {
    const view = graph("a b", "a>a", "a>b", "b>a");
    for (const [from, to] of [
      ["a", "a"],
      ["a", "z"],
      ["z", "a"],
    ] as const) {
      expect(findPaths(view, from, to)).toMatchObject({ distance: null, paths: [], shortestEdgeKeys: [] });
    }
  });

  it("à la limite, garde les plus courts et tous les plus courts restent signalés", () => {
    const view = graph("a b c d e", "a>b", "a>c", "a>d", "b>e", "c>e", "d>e", "b>c");
    expect(findPaths(view, "a", "e", 4)).toMatchObject({ truncated: false });
    expect(findPaths(view, "a", "e", 3)).toMatchObject({ truncated: true });
    const search = findPaths(view, "a", "e", 2);
    expect(chains(search)).toEqual(["a b e", "a c e"]);
    expect(search.truncated).toBe(true);
    expect(search.shortestEdgeKeys).toContain("d>e");
    expect(search.shortestStates).toContain("d");
  });

  it("reste rapide sur un graphe dense, même quand des impasses sont nombreuses", () => {
    const keys = Array.from({ length: 30 }, (_, at) => `s${at}`);
    // Tous reliés entre eux, sauf à la destination, que seul le dernier atteint.
    const dense = keys.slice(0, -1).flatMap((a) => keys.slice(0, -1).flatMap((b) => (a === b ? [] : [`${a}>${b}`])));
    const search = findPaths(graph(keys.join(" "), ...dense, "s28>s29"), "s0", "s29");
    expect(search.paths).toHaveLength(250);
    expect(search.truncated).toBe(true);
    expect(search.distance).toBe(2);
  });
});

describe("findPaths sur les fichiers réels, comparé à un parcours exhaustif", () => {
  it.each(fixtureFiles.filter((path) => !path.endsWith("workflows.xml")))("%s", (path) => {
    const document = load(path);
    const view = buildView(document, buildWorkflow(document));
    const rank = new Map(view.states.map(({ key }, at) => [key, at]));
    const every = (from: string, to: string): string[][] => {
      const found: string[][] = [];
      const explore = (chain: string[]) => {
        const last = chain[chain.length - 1]!;
        if (last === to) {
          found.push(chain);
          return;
        }
        const next = view.edges.filter((edge) => edge.source === last && rank.has(edge.target));
        for (const target of new Set(next.map((edge) => edge.target))) {
          if (!chain.includes(target)) {
            explore([...chain, target]);
          }
        }
      };
      explore([from]);
      const ranks = (chain: string[]) => chain.map((key) => String(rank.get(key)!).padStart(3, "0")).join();
      return found.sort((a, b) => a.length - b.length || (ranks(a) < ranks(b) ? -1 : 1));
    };

    for (const { key: from } of view.states) {
      for (const { key: to } of view.states) {
        if (from === to) {
          continue;
        }
        const expected = every(from, to);
        const search = findPaths(view, from, to, 1000);
        expect(search.paths.map(({ states }) => states)).toEqual(expected);
        const shortest = expected.filter((chain) => chain.length === expected[0]!.length);
        const keys = shortest.flatMap((chain) =>
          view.edges
            .filter((edge) => chain.some((state, at) => edge.source === state && edge.target === chain[at + 1]))
            .map((edge) => edge.key),
        );
        expect(sorted(search.shortestEdgeKeys)).toEqual(sorted(new Set(keys)));
      }
    }
  }, 30_000);
});

describe("pathEmphasis", () => {
  const search = findPaths(graph("a b c d", "a>d", "a>b", "b>c", "c>d"), "a", "d");

  it("sans choix, renforce tous les plus courts", () => {
    const { strong, normal, states } = pathEmphasis(search, null);
    expect(sorted(strong)).toEqual(["a>d"]);
    expect(sorted(normal)).toEqual(["a>b", "b>c", "c>d"]);
    expect(sorted(states)).toEqual(["a", "b", "c", "d"]);
  });

  it("avec un choix, ne renforce que lui", () => {
    const { strong, normal } = pathEmphasis(search, search.paths[1]!.key);
    expect(sorted(strong)).toEqual(["a>b", "b>c", "c>d"]);
    expect(sorted(normal)).toEqual(["a>d"]);
  });

  it("oublie un choix qui n'existe plus", () => {
    expect(pathEmphasis(search, "disparu")).toEqual(pathEmphasis(search, null));
  });
});
