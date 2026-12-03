import { describe, expect, it } from "vitest";
import { edgePath, loopPath } from "../../src/core/layout/edgePath";
import type { Box } from "../../src/core/layout/positions";

const box = (x: number, y: number): Box => ({ x, y, width: 100, height: 50 });
const numbers = (path: string) => path.match(/-?\d+(\.\d+)?/g)!.map(Number);

const onBorder = (x: number, y: number, { x: left, y: top, width, height }: Box) => {
  const inside = x >= left - 0.1 && x <= left + width + 0.1 && y >= top - 0.1 && y <= top + height + 0.1;
  const touches = [x - left, x - left - width, y - top, y - top - height].some((d) => Math.abs(d) <= 0.1);
  return inside && touches;
};

describe("edgePath", () => {
  const a = box(0, 0);
  const b = box(400, 0);

  it("goes from one border to the other", () => {
    const [startX, startY, , , endX, endY] = numbers(edgePath(a, b, 0).path);
    expect(onBorder(startX!, startY!, a)).toBe(true);
    expect(onBorder(endX!, endY!, b)).toBe(true);
  });

  it("separates A→B and B→A: each one goes to the right of its direction", () => {
    // Eastward, the right is at the bottom of the screen; westward, at the top.
    expect(edgePath(a, b, 0).label.y).toBeGreaterThan(25);
    expect(edgePath(b, a, 0).label.y).toBeLessThan(25);
    // Southward, the right is to the west.
    expect(edgePath(a, box(0, 400), 0).label.x).toBeLessThan(50);
  });

  it("spreads parallel arrows apart", () => {
    const [first, second, third] = [0, 1, 2].map((rank) => edgePath(a, b, rank).label.y);
    expect(second! - first!).toBeGreaterThan(10);
    expect(third! - second!).toBeGreaterThan(10);
  });

  it("places the label closer to the source", () => {
    expect(edgePath(a, b, 0).label.x).toBeLessThan(250);
    expect(edgePath(b, a, 0).label.x).toBeGreaterThan(250);
  });

  it("a zero offset keeps the path", () => {
    expect(edgePath(a, b, 1, { x: 0, y: 0 })).toEqual(edgePath(a, b, 1));
  });

  it("a bent arrow goes through the shifted label, without an angle, from border to border", () => {
    const straight = edgePath(a, b, 0).label;
    const { path, label } = edgePath(a, b, 0, { x: 30, y: 200 });
    expect(label).toEqual({ x: straight.x + 30, y: straight.y + 200 });
    const values = numbers(path);
    expect(values).toHaveLength(10);
    const [startX, startY, beforeX, beforeY, throughX, throughY, afterX, afterY, endX, endY] = values;
    expect(onBorder(startX!, startY!, a)).toBe(true);
    expect(onBorder(endX!, endY!, b)).toBe(true);
    expect(throughX).toBeCloseTo(label.x, 0);
    expect(throughY).toBeCloseTo(label.y, 0);
    // Both control points are aligned with the label, on either side.
    const [ux, uy, vx, vy] = [throughX! - beforeX!, throughY! - beforeY!, afterX! - throughX!, afterY! - throughY!];
    expect(Math.abs(ux * vy - uy * vx) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))).toBeLessThan(0.01);
    expect(ux * vx + uy * vy).toBeGreaterThan(0);
  });

  it("does not jump at the start of a move", () => {
    const straight = numbers(edgePath(a, b, 0).path);
    const bent = numbers(edgePath(a, b, 0, { x: 0, y: 0.001 }).path);
    for (const [at, from] of [[0, 0], [1, 1], [8, 4], [9, 5]] as const) {
      expect(Math.abs(bent[at]! - straight[from]!)).toBeLessThanOrEqual(0.1);
    }
    // The label is on the original curve: its control neighbors keep it identical.
    const [, , beforeX, beforeY] = bent;
    const [startX, startY, controlX, controlY] = straight;
    expect(beforeX).toBeCloseTo(startX! + 0.4 * (controlX! - startX!), 0);
    expect(beforeY).toBeCloseTo(startY! + 0.4 * (controlY! - startY!), 0);
  });

  it("remains computable for stacked nodes", () => {
    const { path, label } = edgePath(a, a, 0);
    expect(path).not.toMatch(/NaN|Infinity/);
    expect(Number.isFinite(label.x) && Number.isFinite(label.y)).toBe(true);
  });
});

describe("loopPath", () => {
  const node = box(0, 0);

  it("leaves the border and comes back, passing outside the node", () => {
    const { path, label } = loopPath(node, 0);
    const values = numbers(path);
    expect(onBorder(values[0]!, values[1]!, node)).toBe(true);
    expect(onBorder(values[6]!, values[7]!, node)).toBe(true);
    expect(label.x > 100 || label.y < 0).toBe(true);
  });

  it("when bent, goes through the shifted label without moving its ends", () => {
    const straight = loopPath(node, 0);
    const bent = loopPath(node, 0, { x: 80, y: -40 });
    expect(bent.label).toEqual({ x: straight.label.x + 80, y: straight.label.y - 40 });
    const before = numbers(straight.path);
    const after = numbers(bent.path);
    expect(after).toHaveLength(14);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after.slice(-2)).toEqual(before.slice(-2));
    expect(after[6]).toBeCloseTo(bent.label.x, 0);
    expect(after[7]).toBeCloseTo(bent.label.y, 0);
    expect(loopPath(node, 0, { x: 0, y: 0 })).toEqual(straight);
  });

  it("enlarges the following loops", () => {
    expect(loopPath(node, 1).label.y).toBeLessThan(loopPath(node, 0).label.y);
  });
});
