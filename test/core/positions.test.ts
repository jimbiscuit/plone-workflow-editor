import { describe, expect, it } from "vitest";
import { bendKey, isPositions, parseLayoutFile, placeNodes, serializeLayout } from "../../src/core/layout/positions";

const size = { width: 100, height: 50 };

describe("placeNodes", () => {
  it("garde les positions connues, même superposées", () => {
    const known = { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } };
    expect(placeNodes(known, { a: { x: 500, y: 500 } }, { a: size, b: size })).toEqual(known);
  });

  it("donne aux autres nœuds la position calculée", () => {
    expect(placeNodes({}, { a: { x: 5, y: 7 } }, { a: size })).toEqual({ a: { x: 5, y: 7 } });
  });

  it("descend un nouveau nœud tant qu'il recouvre un nœud placé, quel que soit l'ordre", () => {
    const known = { b: { x: 0, y: 0 }, c: { x: 50, y: 80 } };
    const placed = placeNodes(known, { a: { x: 0, y: 0 } }, { a: size, b: size, c: size });
    expect(placed.a).toEqual({ x: 0, y: 154 });
    expect(placed.b).toEqual(known.b);
  });

  it("ignore les entrées de nœuds absents", () => {
    const placed = placeNodes({ ancien: { x: 0, y: 0 } }, { a: { x: 0, y: 0 } }, { a: size });
    expect(placed).toEqual({ a: { x: 0, y: 0 } });
  });

  it("accepte des clés qui sont aussi des propriétés d'objet", () => {
    const placed = placeNodes({}, {}, { constructor: size, toString: size });
    expect(placed.constructor).toEqual({ x: 0, y: 0 });
    expect(placed.toString).toEqual({ x: 0, y: 74 });
  });
});

describe("definition.layout.json", () => {
  const positions = { "b#2": { x: 1.4, y: -0.4 }, "10": { x: 3, y: 4 }, "2": { x: 5, y: 6 } };

  it("écrit une ligne par nœud, clés triées et coordonnées entières", () => {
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

  it("se relit à l'identique", () => {
    const written = serializeLayout(positions);
    expect(serializeLayout(parseLayoutFile(written)!)).toBe(written);
  });

  it("range les décalages des flèches dans « edges », sans les flèches redressées", () => {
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
    ["flèches illisibles", '{ "version": 1, "nodes": {}, "edges": { "a>t": { "x": 1 } } }'],
    ["liste de flèches", '{ "version": 1, "nodes": {}, "edges": [] }'],
    ["conflit git", '<<<<<<< HEAD\n{ "version": 1, "nodes": {} }\n=======\n'],
    ["fichier vide", ""],
    ["autre version", '{ "version": 2, "nodes": {} }'],
    ["sans nœuds", '{ "version": 1 }'],
    ["coordonnée textuelle", '{ "version": 1, "nodes": { "a": { "x": "1", "y": 2 } } }'],
    ["liste", "[]"],
  ])("est illisible : %s", (_, text) => {
    expect(parseLayoutFile(text)).toBeUndefined();
  });

  it("isPositions refuse les valeurs non finies", () => {
    expect(isPositions({ a: { x: NaN, y: 0 } })).toBe(false);
    expect(isPositions(undefined)).toBe(false);
  });
});
