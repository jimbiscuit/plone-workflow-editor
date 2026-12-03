import { describe, expect, it } from "vitest";
import { bendKey, isPositions, parseLayoutFile, placeNodes, serializeLayout } from "../../src/core/layout/positions";

const size = { width: 100, height: 50 };

describe("placeNodes", () => {
  it("keeps known positions, even stacked ones", () => {
    const known = { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } };
    expect(placeNodes(known, { a: { x: 500, y: 500 } }, { a: size, b: size })).toEqual(known);
  });

  it("gives the other nodes the computed position", () => {
    expect(placeNodes({}, { a: { x: 5, y: 7 } }, { a: size })).toEqual({ a: { x: 5, y: 7 } });
  });

  it("moves a new node down as long as it overlaps a placed node, whatever the order", () => {
    const known = { b: { x: 0, y: 0 }, c: { x: 50, y: 80 } };
    const placed = placeNodes(known, { a: { x: 0, y: 0 } }, { a: size, b: size, c: size });
    expect(placed.a).toEqual({ x: 0, y: 154 });
    expect(placed.b).toEqual(known.b);
  });

  it("ignores entries of missing nodes", () => {
    const placed = placeNodes({ ancien: { x: 0, y: 0 } }, { a: { x: 0, y: 0 } }, { a: size });
    expect(placed).toEqual({ a: { x: 0, y: 0 } });
  });

  it("accepts keys that are also object properties", () => {
    const placed = placeNodes({}, {}, { constructor: size, toString: size });
    expect(placed.constructor).toEqual({ x: 0, y: 0 });
    expect(placed.toString).toEqual({ x: 0, y: 74 });
  });
});

describe("definition.layout.json", () => {
  const positions = { "b#2": { x: 1.4, y: -0.4 }, "10": { x: 3, y: 4 }, "2": { x: 5, y: 6 } };

  it("writes one line per node, sorted keys and integer coordinates", () => {
    expect(serializeLayout(positions)).toBe(
      [
        "{",
        '  "version": 1,',
        '  "nodes": {',
        '    "10": { "x": 3, "y": 4 },',
        '    "2": { "x": 5, "y": 6 },',
        '    "b#2": { "x": 1, "y": 0 }',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    expect(parseLayoutFile(serializeLayout({}))).toEqual({});
  });

  it("reads back identically", () => {
    const written = serializeLayout(positions);
    expect(serializeLayout(parseLayoutFile(written)!)).toBe(written);
  });

  it("puts arrow offsets in “edges”, without straightened arrows", () => {
    const written = serializeLayout({
      b: { x: 1, y: 2 },
      [bendKey("b>t#2")]: { x: 3.6, y: -4 },
      [bendKey("a>t")]: { x: 0, y: 5 },
      [bendKey("b>t")]: { x: 0.2, y: -0.3 },
    });
    expect(written).toBe(
      [
        "{",
        '  "version": 1,',
        '  "nodes": {',
        '    "b": { "x": 1, "y": 2 }',
        "  },",
        '  "edges": {',
        '    "a>t": { "x": 0, "y": 5 },',
        '    "b>t#2": { "x": 4, "y": -4 }',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    expect(parseLayoutFile(written)).toEqual({
      b: { x: 1, y: 2 },
      [bendKey("a>t")]: { x: 0, y: 5 },
      [bendKey("b>t#2")]: { x: 4, y: -4 },
    });
    expect(serializeLayout({ [bendKey("a>t")]: { x: 0, y: 0 } })).toBe(serializeLayout({}));
  });

  it.each([
    ["unreadable arrows", '{ "version": 1, "nodes": {}, "edges": { "a>t": { "x": 1 } } }'],
    ["list of arrows", '{ "version": 1, "nodes": {}, "edges": [] }'],
    ["git conflict", '<<<<<<< HEAD\n{ "version": 1, "nodes": {} }\n=======\n'],
    ["empty file", ""],
    ["other version", '{ "version": 2, "nodes": {} }'],
    ["without nodes", '{ "version": 1 }'],
    ["textual coordinate", '{ "version": 1, "nodes": { "a": { "x": "1", "y": 2 } } }'],
    ["list", "[]"],
  ])("is unreadable: %s", (_, text) => {
    expect(parseLayoutFile(text)).toBeUndefined();
  });

  it("isPositions refuses non-finite values", () => {
    expect(isPositions({ a: { x: NaN, y: 0 } })).toBe(false);
    expect(isPositions(undefined)).toBe(false);
  });
});
