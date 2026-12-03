import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEdits, type TextEdit } from "../../src/core/edit/primitives";
import { attributeValue, type Element, parseXml, textContent, walk, type XmlDocument } from "../../src/core/xml/tree";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

/** All the XML files of the fixtures, including those added in `real/`. */
export const fixtureFiles: string[] = readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
  .filter((path) => path.toLowerCase().endsWith(".xml"))
  .sort();

export const readBytes = (path: string): Buffer => readFileSync(join(FIXTURES, path));

/** Strict decoding, which keeps the BOM. */
export const readFixture = (path: string): string =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readBytes(path));

/** Each fixture as is, then in CRLF and with a BOM. */
export const fixtureVariants: [string, () => string][] = fixtureFiles.flatMap((path) => {
  const lf = () => readFixture(path).replace(/^﻿/, "").replace(/\r\n/g, "\n");
  return [
    [path, () => readFixture(path)],
    [`${path} (CRLF)`, () => lf().replace(/\n/g, "\r\n")],
    [`${path} (BOM + CRLF)`, () => "﻿" + lf().replace(/\n/g, "\r\n")],
  ] satisfies [string, () => string][];
});

export const load = (path: string): XmlDocument => parseXml(readFixture(path));

export const apply = (document: XmlDocument, edits: TextEdit[]): string => applyEdits(document.text, edits);

/** All elements with this name, optionally with this attribute value. */
export function findAll(root: Element, name: string, attribute?: [string, string]): Element[] {
  return [...walk(root)].filter(
    (element) =>
      element.name === name && (!attribute || attributeValue(element, attribute[0]) === attribute[1]),
  );
}

export function find(root: Element, name: string, attribute?: [string, string]): Element {
  const [found] = findAll(root, name, attribute);
  if (!found) {
    throw new Error(`<${name}> ${attribute?.join("=") ?? ""} introuvable`);
  }
  return found;
}

/** Number (starting at 1) of the line containing `offset`. */
export const lineNumber = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/**
 * Expected text: starting at line `at`, removes `remove` lines and adds
 * `added`. Comparing with this result checks the exact diff.
 */
export function withLines(text: string, at: number, remove: number, ...added: string[]): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/(?<=\n)/);
  lines.splice(at - 1, remove, ...added.map((line) => line + eol));
  return lines.join("");
}

export interface Snapshot {
  name: string;
  attrs: [string, string | undefined][];
  text: string;
  children: Snapshot[];
}

/** Content of an element, independent of its formatting. */
export function snapshot(document: XmlDocument, element: Element = document.root): Snapshot {
  return {
    name: element.name,
    attrs: element.attrs.map(({ name }) => [name, attributeValue(element, name)]),
    text: element.children.length > 0 ? "" : textContent(document, element).trim(),
    children: element.children.map((child) => snapshot(document, child)),
  };
}
