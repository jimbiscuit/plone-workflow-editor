// Ce que partagent les opérations métier.

import type { State, Workflow } from "../model/dcworkflow";
import { findState } from "../view/workflowView";
import { assertXmlCharacters, escapeAttribute, escapeText } from "../xml/entities";
import { attributeValue, type Element, type XmlDocument } from "../xml/tree";
import { type InsertPosition, setAttr, type TextEdit } from "./primitives";

/** Demande impossible à satisfaire. Le message est montré à l'utilisateur. */
export class OperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperationError";
  }
}

export const fail = (message: string): never => {
  throw new OperationError(message);
};

export const gone = (): never => fail("Cet élément n'existe plus dans le XML.");

export const stateAt = (workflow: Workflow, key: string): State => findState(workflow, key) ?? gone();

export const list = (ids: readonly string[]) => ids.join(", ");

/** Comme `setAttr`, mais un attribut absent vaut déjà `""`. */
export function write(element: Element, name: string, value: string | undefined): TextEdit[] {
  return value === undefined || (attributeValue(element, name) ?? "") === value
    ? []
    : setAttr(element, name, value);
}

/** Ne réécrit pas un booléen équivalent (`true`, `yes`, `True`…). */
export function writeFlag(element: Element, name: string, value: boolean | undefined): TextEdit[] {
  const current = ["true", "yes"].includes((attributeValue(element, name) ?? "").toLowerCase());
  return value === undefined || current === value ? [] : setAttr(element, name, value ? "True" : "False");
}

/** `<name a="b">texte</name>`, valeurs échappées. */
export function elementXml(name: string, attributes: [string, string][], text?: string): string {
  const written = attributes.map(([attribute, value]) => {
    assertXmlCharacters(value);
    return ` ${attribute}="${escapeAttribute(value, '"')}"`;
  });
  if (text === undefined) {
    return `<${name}${written.join("")}/>`;
  }
  assertXmlCharacters(text);
  return `<${name}${written.join("")}>${escapeText(text)}</${name}>`;
}

/** Remplacer ou retirer un élément ne doit pas effacer un commentaire. */
export function keepComments(document: XmlDocument, element: Element): void {
  if (document.text.slice(element.start, element.end).includes("<!--")) {
    fail(`<${element.name}> contient un commentaire, qui serait perdu.`);
  }
}

/** Ordre des enfants de `<dc-workflow>` dans les exports. */
const ROOT_ORDER = ["permission", "state", "transition", "variable"];

/** Après le dernier élément de même nom, sinon avant le premier qui doit le suivre. */
export function rootPosition(root: Element, name: string): InsertPosition {
  const last = root.children.filter((child) => child.name === name).at(-1);
  if (last) {
    return { after: last };
  }
  const rank = ROOT_ORDER.indexOf(name);
  const next = root.children.find((child) => ROOT_ORDER.indexOf(child.name) > rank);
  return next ? { before: next } : "last";
}
