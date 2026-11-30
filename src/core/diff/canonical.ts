import { attributeValue, type Element, textContent, type XmlDocument } from "../xml/tree";
import type { RawDiff } from "./types";

/**
 * Le sens d'un élément, sans sa mise en forme : ni indentation, ni guillemets, ni
 * ordre des attributs, ni commentaires. Les blancs à l'intérieur d'un texte comptent.
 */
export function canonical(document: XmlDocument, element: Element): string {
  const text = textContent(document, element).trim();
  const attributes = element.attrs
    .map(({ name }) => [name, attributeValue(element, name)] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    element.name,
    attributes,
    // Entre des enfants, les blancs ne sont que de la mise en forme.
    element.children.length > 0 ? text.replace(/\s+/g, " ") : text,
    element.children.map((child) => canonical(document, child)),
  ]);
}

export const noRawDiff = (): RawDiff => ({ added: [], removed: [] });

/** Les éléments non gérés d'un côté et de l'autre, sans tenir compte de leur ordre. */
export interface RawSide {
  document: XmlDocument;
  elements: readonly Element[];
}

/** `excerpts` : les extraits de `base`, dans le même ordre que ses éléments. */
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
