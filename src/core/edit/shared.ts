// What the business operations share.

import type { State, Workflow } from "../model/dcworkflow";
import { findState } from "../view/workflowView";
import { assertXmlCharacters, escapeAttribute, escapeText } from "../xml/entities";
import { attributeValue, type Element, type XmlDocument } from "../xml/tree";
import { type InsertPosition, setAttr, type TextEdit } from "./primitives";

/** Request that cannot be satisfied. The message is shown to the user. */
export class OperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperationError";
  }
}

export const fail = (message: string): never => {
  throw new OperationError(message);
};

export const gone = (): never => fail("This element no longer exists in the XML.");

export const stateAt = (workflow: Workflow, key: string): State => findState(workflow, key) ?? gone();

export const list = (ids: readonly string[]) => ids.join(", ");

/** Like `setAttr`, but a missing attribute is already `""`. */
export function write(element: Element, name: string, value: string | undefined): TextEdit[] {
  return value === undefined || (attributeValue(element, name) ?? "") === value
    ? []
    : setAttr(element, name, value);
}

/** Does not rewrite an equivalent boolean (`true`, `yes`, `True`…). */
export function writeFlag(element: Element, name: string, value: boolean | undefined): TextEdit[] {
  const current = ["true", "yes"].includes((attributeValue(element, name) ?? "").toLowerCase());
  return value === undefined || current === value ? [] : setAttr(element, name, value ? "True" : "False");
}

/** `<name a="b">text</name>`, with escaped values. */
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

/** Replacing or removing an element must not erase a comment. */
export function keepComments(document: XmlDocument, element: Element): void {
  if (document.text.slice(element.start, element.end).includes("<!--")) {
    fail(`<${element.name}> contains a comment, which would be lost.`);
  }
}

/** Order of the children of `<dc-workflow>` in exports. */
const ROOT_ORDER = ["permission", "state", "transition", "variable"];

/** After the last element of the same name, otherwise before the first one that must follow it. */
export function rootPosition(root: Element, name: string): InsertPosition {
  const last = root.children.filter((child) => child.name === name).at(-1);
  if (last) {
    return { after: last };
  }
  const rank = ROOT_ORDER.indexOf(name);
  const next = root.children.find((child) => ROOT_ORDER.indexOf(child.name) > rank);
  return next ? { before: next } : "last";
}
