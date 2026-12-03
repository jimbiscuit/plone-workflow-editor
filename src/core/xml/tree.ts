import { decodeAttribute, decodeText, normalizeLineEndings } from "./entities";
import { XmlError, lineAt } from "./errors";
import { type Attribute, type Range, type Token, tokenize } from "./tokenizer";

/** Tree element. No pointer to the parent: the tree stays JSON-serializable. */
export interface Element {
  name: string;
  attrs: Attribute[];
  start: number;
  end: number;
  openTag: Range;
  /** `null` for a self-closing tag. */
  closeTag: Range | null;
  selfClosing: boolean;
  /** Whitespace at the start of the line holding the opening tag. */
  lineIndent: string;
  children: Element[];
  /** Texts and CDATA blocks directly contained, CDATA delimiters included. */
  textRanges: Range[];
}

export interface XmlDocument {
  text: string;
  tokens: Token[];
  root: Element;
  /** Line ending of the first line, used for insertions. */
  eol: "\n" | "\r\n";
}

export function parseXml(text: string): XmlDocument {
  const tokens = tokenize(text);
  const stack: Element[] = [];
  let root: Element | undefined;

  const fail = (offset: number, message: string): never => {
    throw new XmlError(text, offset, message);
  };

  for (const token of tokens) {
    const parent = stack.at(-1);
    switch (token.type) {
      case "startTag":
      case "emptyTag": {
        const selfClosing = token.type === "emptyTag";
        const element: Element = {
          name: token.name,
          attrs: token.attrs,
          start: token.start,
          end: token.end,
          openTag: { start: token.start, end: token.end },
          closeTag: null,
          selfClosing,
          lineIndent: indentOfLine(text, token.start),
          children: [],
          textRanges: [],
        };
        if (parent) {
          parent.children.push(element);
        } else if (root) {
          fail(token.start, `<${token.name}>: an XML document has only one root element.`);
        } else {
          root = element;
        }
        if (!selfClosing) {
          stack.push(element);
        }
        break;
      }
      case "endTag": {
        if (!parent) {
          fail(token.start, `</${token.name}> closes no tag.`);
        } else if (parent.name !== token.name) {
          fail(
            token.start,
            `Unexpected </${token.name}>: <${parent.name}> (line ${lineAt(text, parent.start)}) is not closed.`,
          );
        } else {
          parent.closeTag = { start: token.start, end: token.end };
          parent.end = token.end;
          stack.pop();
        }
        break;
      }
      case "text":
      case "cdata": {
        const range = { start: token.start, end: token.end };
        if (parent) {
          parent.textRanges.push(range);
        } else if (token.type === "cdata" || /[^ \t\r\n]/.test(text.slice(token.start, token.end))) {
          fail(token.start, "Text outside the root element.");
        }
        break;
      }
      case "doctype":
        if (root) {
          fail(token.start, "DOCTYPE after the start of the root element.");
        }
        break;
      case "pi":
        if (/^<\?xml[ \t\r\n?]/i.test(text.slice(token.start, token.start + 6))) {
          const first = tokens[0]!.type === "bom" ? 1 : 0;
          if (token.start !== first) {
            fail(token.start, "The <?xml?> declaration must be at the very start of the file.");
          }
        }
        break;
    }
  }

  const unclosed = stack.at(-1);
  if (unclosed) {
    fail(unclosed.start, `<${unclosed.name}> is not closed.`);
  }
  if (!root) {
    return fail(text.length, "No root element.");
  }

  const newline = text.indexOf("\n");
  return { text, tokens, root, eol: text[newline - 1] === "\r" ? "\r\n" : "\n" };
}

/** Start of the line containing `offset`, after the possible BOM. */
export function lineStartOf(text: string, offset: number): number {
  const start = offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
  return start === 0 && offset > 0 && text.charCodeAt(0) === 0xfeff ? 1 : start;
}

function indentOfLine(text: string, offset: number): string {
  const pattern = /[ \t]*/y;
  pattern.lastIndex = lineStartOf(text, offset);
  return pattern.exec(text)![0];
}

/** True if only whitespace precedes `offset` on its line. */
export function startsItsLine(text: string, offset: number): boolean {
  return /^[ \t]*$/.test(text.slice(lineStartOf(text, offset), offset));
}

/** All elements, in document order. */
export function* walk(element: Element): Generator<Element> {
  yield element;
  for (const child of element.children) {
    yield* walk(child);
  }
}

export function findAttribute(element: Element, name: string): Attribute | undefined {
  return element.attrs.find((attribute) => attribute.name === name);
}

/** Decoded value of an attribute, or `undefined` if it is missing. */
export function attributeValue(element: Element, name: string): string | undefined {
  const attribute = findAttribute(element, name);
  return attribute && decodeAttribute(attribute.rawValue);
}

/** Decoded text directly contained in the element, whitespace included. */
export function textContent(document: XmlDocument, element: Element): string {
  return element.textRanges
    .map(({ start, end }) => {
      const raw = document.text.slice(start, end);
      return raw.startsWith("<![CDATA[") ? normalizeLineEndings(raw.slice(9, -3)) : decodeText(raw);
    })
    .join("");
}

interface IndentStatistics {
  byPair: Map<string, Map<string, number>>;
  byParent: Map<string, Map<string, number>>;
  all: Map<string, number>;
}

const statisticsCache = new WeakMap<XmlDocument, IndentStatistics>();

/**
 * Usual indentation step between `parentName` and a `childName` child in this
 * file. Failing that, that of the children of `parentName`, then of the whole
 * file. Real files do not have a single step.
 */
export function usualIndent(document: XmlDocument, parentName: string, childName: string): string {
  let statistics = statisticsCache.get(document);
  if (!statistics) {
    statistics = collectIndents(document);
    statisticsCache.set(document, statistics);
  }
  const counts =
    statistics.byPair.get(`${parentName} ${childName}`) ??
    statistics.byParent.get(parentName) ??
    statistics.all;
  return mostFrequent(counts)[0] ?? " ";
}

function collectIndents(document: XmlDocument): IndentStatistics {
  const statistics: IndentStatistics = { byPair: new Map(), byParent: new Map(), all: new Map() };
  const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const countIn = (table: Map<string, Map<string, number>>, name: string, key: string) => {
    const counts = table.get(name) ?? new Map<string, number>();
    table.set(name, counts);
    count(counts, key);
  };

  for (const parent of walk(document.root)) {
    for (const child of parent.children) {
      const deeper =
        child.lineIndent.length > parent.lineIndent.length && child.lineIndent.startsWith(parent.lineIndent);
      if (deeper && startsItsLine(document.text, child.start)) {
        const step = child.lineIndent.slice(parent.lineIndent.length);
        countIn(statistics.byPair, `${parent.name} ${child.name}`, step);
        countIn(statistics.byParent, parent.name, step);
        count(statistics.all, step);
      }
    }
  }
  return statistics;
}

/** Most frequent keys (several in case of a tie). */
export function mostFrequent(counts: Map<string, number>): string[] {
  const best = Math.max(0, ...counts.values());
  return [...counts].filter(([, total]) => total === best).map(([key]) => key);
}
