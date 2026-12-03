import { attributeValue, type Element, textContent, type XmlDocument } from "../xml/tree";
import type { RawDiff } from "./types";

/**
 * The meaning of an element, without its formatting: no indentation, quotes,
 * attribute order or comments. Whitespace inside a text counts.
 */
export function canonical(document: XmlDocument, element: Element): string {
  const text = textContent(document, element).trim();
  const attributes = element.attrs
    .map(({ name }) => [name, attributeValue(element, name)] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    element.name,
    attributes,
    // Between children, whitespace is only formatting.
    element.children.length > 0 ? text.replace(/\s+/g, " ") : text,
    element.children.map((child) => canonical(document, child)),
  ]);
}

export const noRawDiff = (): RawDiff => ({ added: [], removed: [] });

/** Unmanaged elements on one side and on the other, ignoring their order. */
export interface RawSide {
  document: XmlDocument;
  elements: readonly Element[];
}

/** `excerpts`: the excerpts of `base`, in the same order as its elements. */
export function diffRaw(base: RawSide, excerpts: readonly string[], current: RawSide): RawDiff {
  const remaining = base.elements.map((element) => canonical(base.document, element));
  const added: number[] = [];
  const matched = new Set<number>();
  current.elements.forEach((element, index) => {
    const wanted = canonical(current.document, element);
    const at = remaining.findIndex((value, position) => value === wanted && !matched.has(position));
    if (at === -1) {
      added.push(index);
    } else {
      matched.add(at);
    }
  });
  return { added, removed: excerpts.filter((_, index) => !matched.has(index)) };
}
