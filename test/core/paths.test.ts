import { describe, expect, it } from "vitest";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { findPaths, pathEmphasis, type PathSearch } from "../../src/core/view/paths";
import { buildView, type WorkflowView } from "../../src/core/view/workflowView";
import { fixtureFiles, load } from "./helpers";

/** A graph written as “a>b” arrows; the key of an arrow is this text, numbered if repeated. */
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
  it("follows a chain, in the direction of the arrows only", () => {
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

  it("sorts by length, then in state order, and gathers all the shortest ones", () => {
    const view = graph("a b c d e", "a>c", "c>e", "a>b", "b>d", "d>e", "a>d", "b>e");
    const search = findPaths(view, "a", "e");
    expect(chains(search)).toEqual(["a b e", "a c e", "a d e", "a b d e"]);
    expect(search.distance).toBe(2);
    expect(sorted(search.shortestEdgeKeys)).toEqual(sorted(["a>b", "b>e", "a>c", "c>e", "a>d", "d>e"]));
    expect(search.shortestStates).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("groups the parallel arrows of a step into a single path", () => {
    const search = findPaths(graph("a b", "a>b", "a>b"), "a", "b");
    expect(chains(search)).toEqual(["a b"]);
    expect(search.paths[0]!.hops[0]!.edgeKeys).toEqual(["a>b", "a>b#2"]);
    expect(search.shortestEdgeKeys).toEqual(["a>b", "a>b#2"]);
  });

  it("ignores loops, cycles and arrows towards a ghost", () => {
    const view = graph("a b c", "a>a", "a>b", "b>a", "b>c", "c>b", "a>?state:x");
    expect(chains(findPaths(view, "a", "c"))).toEqual(["a b c"]);
  });

  it("finds nothing between a state and itself, or for an unknown key", () => {
    const view = graph("a b", "a>a", "a>b", "b>a");
    for (const [from, to] of [
      ["a", "a"],
      ["a", "z"],
      ["z", "a"],
    ] as const) {
      expect(findPaths(view, from, to)).toMatchObject({ distance: null, paths: [], shortestEdgeKeys: [] });
    }
  });

  it("at the limit, keeps the shortest ones and all the shortest are still reported", () => {
    const view = graph("a b c d e", "a>b", "a>c", "a>d", "b>e", "c>e", "d>e", "b>c");
    expect(findPaths(view, "a", "e", 4)).toMatchObject({ truncated: false });
    expect(findPaths(view, "a", "e", 3)).toMatchObject({ truncated: true });
    const search = findPaths(view, "a", "e", 2);
    expect(chains(search)).toEqual(["a b e", "a c e"]);
    expect(search.truncated).toBe(true);
    expect(search.shortestEdgeKeys).toContain("d>e");
    expect(search.shortestStates).toContain("d");
  });

  it("stays fast on a dense graph, even with many dead ends", () => {
    const keys = Array.from({ length: 30 }, (_, at) => `s${at}`);
    // All linked to each other, except to the destination, which only the last one reaches.
    const dense = keys.slice(0, -1).flatMap((a) => keys.slice(0, -1).flatMap((b) => (a === b ? [] : [`${a}>${b}`])));
    const search = findPaths(graph(keys.join(" "), ...dense, "s28>s29"), "s0", "s29");
    expect(search.paths).toHaveLength(250);
    expect(search.truncated).toBe(true);
    expect(search.distance).toBe(2);
  });
});

describe("findPaths on the real files, compared with an exhaustive traversal", () => {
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

  it("without a choice, highlights all the shortest ones", () => {
    const { strong, normal, states } = pathEmphasis(search, null);
    expect(sorted(strong)).toEqual(["a>d"]);
    expect(sorted(normal)).toEqual(["a>b", "b>c", "c>d"]);
    expect(sorted(states)).toEqual(["a", "b", "c", "d"]);
  });

  it("with a choice, only highlights it", () => {
    const { strong, normal } = pathEmphasis(search, search.paths[1]!.key);
    expect(sorted(strong)).toEqual(["a>b", "b>c", "c>d"]);
    expect(sorted(normal)).toEqual(["a>d"]);
  });

  it("forgets a choice that no longer exists", () => {
    expect(pathEmphasis(search, "disparu")).toEqual(pathEmphasis(search, null));
  });
});
