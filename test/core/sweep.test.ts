// Applies the primitives to all the elements of all the fixtures. Edits are
// grouped so that each file is only re-read a few times.
import { describe, expect, it } from "vitest";
import { applyEdits, insertChild, removeElement, setAttr, setText } from "../../src/core/edit/primitives";
import { type Element, parseXml, textContent, walk, type XmlDocument } from "../../src/core/xml/tree";
import { apply, fixtureVariants, type Snapshot, snapshot } from "./helpers";

const SUFFIX = `&<>"'é`;

const hasComment = (document: XmlDocument, element: Element) =>
  element.closeTag !== null &&
  document.text.slice(element.openTag.end, element.closeTag.start).includes("<!--");

const textLeaves = (document: XmlDocument) =>
  [...walk(document.root)].filter((element) => element.children.length === 0 && !hasComment(document, element));

/** Copy of a snapshot, transformed element by element (`null` removes it). */
function transform(
  document: XmlDocument,
  change: (element: Element, copy: Snapshot) => Snapshot | null,
  element: Element = document.root,
): Snapshot | null {
  const copy = snapshot(document, element);
  copy.children = element.children.flatMap((child) => transform(document, change, child) ?? []);
  return change(element, copy);
}

describe.each(fixtureVariants)("sweep of %s", (_, read) => {
  const document = parseXml(read());
  const elements = [...walk(document.root)];

  it("writes nothing when the values do not change", () => {
    for (const element of elements) {
      for (const [name, value] of snapshot(document, element).attrs) {
        expect(setAttr(element, name, value!)).toEqual([]);
      }
    }
    for (const element of textLeaves(document)) {
      expect(setText(document, element, textContent(document, element))).toEqual([]);
      expect(setText(document, element, textContent(document, element).trim())).toEqual([]);
    }
  });

  it("only changes the targeted attribute values", () => {
    const edits = elements.flatMap((element) =>
      snapshot(document, element).attrs.flatMap(([name, value]) => setAttr(element, name, value + SUFFIX)),
    );
    const expected = transform(document, (_, copy) => ({
      ...copy,
      attrs: copy.attrs.map(([name, value]) => [name, value + SUFFIX]),
    }));
    expect(snapshot(parseXml(apply(document, edits)))).toEqual(expected);
  });

  it("only changes the targeted texts", () => {
    const leaves = new Set(textLeaves(document));
    const edits = [...leaves].flatMap((element) =>
      setText(document, element, textContent(document, element).trim() + SUFFIX),
    );
    const expected = transform(document, (element, copy) =>
      leaves.has(element) ? { ...copy, text: copy.text + SUFFIX } : copy,
    );
    expect(snapshot(parseXml(apply(document, edits)))).toEqual(expected);
  });

  it("reads back after deleting all leaves, without touching the rest", () => {
    const leaves = new Set(elements.filter((element) => element !== document.root && element.children.length === 0));
    const edits = [...leaves].flatMap((element) => removeElement(document, element));
    const expected = transform(document, (element, copy) => (leaves.has(element) ? null : copy));
    expect(snapshot(parseXml(apply(document, edits)))).toEqual(expected);
  });

  it("removes each element with its whole lines or its range only", () => {
    for (const [at, element] of elements.entries()) {
      if (element === document.root) {
        continue;
      }
      const [edit] = removeElement(document, element);
      const removed = document.text.slice(edit!.start, edit!.end);
      expect(removed.trim()).toBe(document.text.slice(element.start, element.end));
      // Full re-read on a sample.
      if (at % 97 === 0) {
        const expected = transform(document, (candidate, copy) => (candidate === element ? null : copy));
        expect(snapshot(parseXml(applyEdits(document.text, [edit!])))).toEqual(expected);
      }
    }
  });

  it("gets the original file back after insertion then deletion in each parent", () => {
    const parents = elements.filter((element) => element.children.length > 0);
    const inserted = apply(
      document,
      parents.flatMap((parent) => insertChild(document, parent, "<marqueur/>")),
    );
    const after = parseXml(inserted);
    const markers = [...walk(after.root)].filter(({ name }) => name === "marqueur");
    expect(markers).toHaveLength(parents.length);
    expect(apply(after, markers.flatMap((marker) => removeElement(after, marker)))).toBe(document.text);
  });
});
