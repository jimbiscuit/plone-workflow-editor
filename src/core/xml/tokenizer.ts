import { FORBIDDEN_CHARACTER, findInvalidReference } from "./entities";
import { XmlError } from "./errors";

/** `[start, end)` range in the source text. */
export interface Range {
  start: number;
  end: number;
}

export interface Attribute {
  name: string;
  /** Text between the quotes, not decoded. */
  rawValue: string;
  quote: '"' | "'";
  /** From the start of the name to the closing quote included. */
  range: Range;
  /** Between the quotes. */
  valueRange: Range;
}

export type Token = Range &
  (
    | { type: "bom" | "pi" | "doctype" | "comment" | "cdata" | "text" }
    | { type: "startTag" | "emptyTag"; name: string; attrs: Attribute[] }
    | { type: "endTag"; name: string }
  );

const NAME = /[A-Za-z_:À-�][\w.\-:·À-�]*/y;
const SPACES = /[ \t\r\n]*/y;

/**
 * Splits the text into contiguous tokens: put end to end, they give back the
 * exact text. The text is never normalized.
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;

  const fail = (offset: number, message: string): never => {
    throw new XmlError(text, offset, message);
  };

  const forbidden = FORBIDDEN_CHARACTER.exec(text);
  if (forbidden) {
    fail(forbidden.index, "Character forbidden in XML.");
  }

  const checkReferences = (start: number, end: number): void => {
    const invalid = findInvalidReference(text.slice(start, end));
    if (invalid !== -1) {
      fail(start + invalid, "Lone “&” or unknown entity (write “&amp;” for the & character).");
    }
  };

  /** Position following `terminator`, searched from `from`. */
  const endOf = (terminator: string, from: number, what: string): number => {
    const index = text.indexOf(terminator, from);
    return index === -1 ? fail(position, `Unterminated ${what}.`) : index + terminator.length;
  };

  const readName = (from: number): string | undefined => {
    NAME.lastIndex = from;
    return NAME.exec(text)?.[0];
  };

  const skipSpaces = (from: number): number => {
    SPACES.lastIndex = from;
    SPACES.exec(text);
    return SPACES.lastIndex;
  };

  const readDoctype = (): number => {
    let depth = 0;
    for (let i = position + 2; i < text.length; i++) {
      const character = text[i]!;
      if (character === '"' || character === "'") {
        const close = text.indexOf(character, i + 1);
        if (close === -1) {
          break;
        }
        i = close;
      } else if (character === "[") {
        depth++;
      } else if (character === "]") {
        depth--;
      } else if (character === ">" && depth <= 0) {
        return i + 1;
      }
    }
    return fail(position, "Unterminated DOCTYPE.");
  };

  const readEndTag = (): Token => {
    const name = readName(position + 2) ?? fail(position, "Invalid closing tag name.");
    const close = skipSpaces(position + 2 + name.length);
    if (text[close] !== ">") {
      fail(position, `Unterminated </${name}> tag.`);
    }
    return { type: "endTag", name, start: position, end: close + 1 };
  };

  const readStartTag = (): Token => {
    const name = readName(position + 1) ?? fail(position, "“<” not followed by a tag name (write “&lt;”).");
    const attrs: Attribute[] = [];
    let cursor = position + 1 + name.length;

    for (;;) {
      const next = skipSpaces(cursor);
      if (text[next] === ">") {
        return { type: "startTag", name, attrs, start: position, end: next + 1 };
      }
      if (text.startsWith("/>", next)) {
        return { type: "emptyTag", name, attrs, start: position, end: next + 2 };
      }
      const attributeName = next > cursor ? readName(next) : undefined;
      if (attributeName === undefined) {
        return fail(position, `Unterminated or malformed <${name}> tag.`);
      }
      const equals = skipSpaces(next + attributeName.length);
      if (text[equals] !== "=") {
        fail(next, `Attribute “${attributeName}” without a value.`);
      }
      const open = skipSpaces(equals + 1);
      const quote = text[open];
      if (quote !== '"' && quote !== "'") {
        return fail(next, `Unquoted value for attribute “${attributeName}”.`);
      }
      const close = text.indexOf(quote, open + 1);
      if (close === -1) {
        fail(next, `Unterminated value for attribute “${attributeName}”.`);
      }
      const rawValue = text.slice(open + 1, close);
      if (rawValue.includes("<")) {
        fail(next, `“<” in the value of attribute “${attributeName}”: missing quote?`);
      }
      checkReferences(open + 1, close);
      if (attrs.some((attribute) => attribute.name === attributeName)) {
        fail(next, `Duplicate attribute “${attributeName}”.`);
      }
      attrs.push({
        name: attributeName,
        rawValue,
        quote,
        range: { start: next, end: close + 1 },
        valueRange: { start: open + 1, end: close },
      });
      cursor = close + 1;
    }
  };

  const readToken = (): Token => {
    const start = position;
    if (text[start] !== "<") {
      const next = text.indexOf("<", start);
      const end = next === -1 ? text.length : next;
      checkReferences(start, end);
      const illegal = text.slice(start, end).indexOf("]]>");
      if (illegal !== -1) {
        fail(start + illegal, "“]]>” is forbidden in a text.");
      }
      return { type: "text", start, end };
    }
    if (text.startsWith("<!--", start)) {
      const end = endOf("-->", start + 4, "comment");
      if (text.indexOf("--", start + 4) < end - 3) {
        fail(start, "“--” is forbidden inside a comment.");
      }
      return { type: "comment", start, end };
    }
    if (text.startsWith("<![CDATA[", start)) {
      return { type: "cdata", start, end: endOf("]]>", start + 9, "CDATA block") };
    }
    if (text.startsWith("<!DOCTYPE", start)) {
      return { type: "doctype", start, end: readDoctype() };
    }
    if (text.startsWith("<?", start)) {
      return { type: "pi", start, end: endOf("?>", start + 2, "“<?” instruction") };
    }
    if (text.startsWith("</", start)) {
      return readEndTag();
    }
    return readStartTag();
  };

  if (text.charCodeAt(0) === 0xfeff) {
    tokens.push({ type: "bom", start: 0, end: 1 });
    position = 1;
  }
  while (position < text.length) {
    const token = readToken();
    tokens.push(token);
    position = token.end;
  }
  return tokens;
}
