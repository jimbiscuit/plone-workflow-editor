import { describe, expect, it } from "vitest";
import { XmlError } from "../../src/core/xml/errors";
import { tokenize } from "../../src/core/xml/tokenizer";
import { parseXml } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, readBytes, readFixture } from "./helpers";

describe("round trip", () => {
  it.each(fixtureFiles)("gives back the bytes of %s", (path) => {
    const text = readFixture(path);
    const rebuilt = tokenize(text)
      .map(({ start, end }) => text.slice(start, end))
      .join("");
    expect(Buffer.from(rebuilt, "utf8").equals(readBytes(path))).toBe(true);
  });

  // Reconstruction succeeds almost by construction: we also check that each
  // range designates the right content.
  it.each(fixtureVariants)("splits %s correctly", (_, read) => {
    const text = read();
    let position = 0;
    for (const token of tokenize(text)) {
      expect(token.start).toBe(position);
      expect(token.end).toBeGreaterThan(token.start);
      position = token.end;
      const raw = text.slice(token.start, token.end);

      switch (token.type) {
        case "bom":
          expect(raw).toBe("﻿");
          break;
        case "text":
          expect(raw).not.toContain("<");
          break;
        case "comment":
          expect(raw).toMatch(/^<!--[\s\S]*-->$/);
          break;
        case "cdata":
          expect(raw).toMatch(/^<!\[CDATA\[[\s\S]*\]\]>$/);
          break;
        case "pi":
          expect(raw).toMatch(/^<\?[\s\S]*\?>$/);
          break;
        case "doctype":
          expect(raw).toMatch(/^<!DOCTYPE[\s\S]*>$/);
          break;
        case "endTag":
          expect(raw.startsWith(`</${token.name}`) && raw.endsWith(">")).toBe(true);
          break;
        case "startTag":
        case "emptyTag":
          expect(raw.startsWith(`<${token.name}`)).toBe(true);
          expect(raw.endsWith("/>")).toBe(token.type === "emptyTag");
          for (const { name, quote, rawValue, range, valueRange } of token.attrs) {
            expect(text.slice(range.start, range.end)).toMatch(/^[^\s=]+\s*=\s*["']/);
            expect(text.startsWith(name, range.start)).toBe(true);
            expect(text[valueRange.start - 1]).toBe(quote);
            expect(text[valueRange.end]).toBe(quote);
            expect(range.end).toBe(valueRange.end + 1);
            expect(text.slice(valueRange.start, valueRange.end)).toBe(rawValue);
          }
          break;
      }
    }
    expect(position).toBe(text.length);
  });

  it("accepts a DOCTYPE, an instruction and a “>” in an attribute", () => {
    const text = '<?xml version="1.0"?>\n<!DOCTYPE a [ <!ELEMENT a ANY> ]>\n<?pi x?><a b="1>0"/>\n';
    expect(tokenize(text).map(({ type }) => type)).toEqual([
      "pi", "text", "doctype", "text", "pi", "emptyTag", "text",
    ]);
  });
});

describe("errors", () => {
  it.each<[string, string, number, RegExp]>([
    ["unterminated opening tag", "<a>\n<b", 2, /Unterminated/],
    ["unclosed quote", '<a>\n<b c="1/>\n</a>', 2, /Unterminated/],
    ["forgotten quote before another tag", '<a>\n<b c="1/>\n<d e="2"/>\n</a>', 2, /without a value|malformed|quote/],
    ["unquoted attribute", "<a>\n<b c=1/></a>", 2, /Unquoted/],
    ["attribute without value", "<a\n b/>", 2, /without a value/],
    ["attributes stuck together", '<a b="1"c="2"/>', 1, /malformed/],
    ["duplicate attribute", '<a b="1"\n b="2"/>', 2, /Duplicate/],
    ["lone “&”", "<a>\n\nA & B</a>", 3, /unknown entity/],
    ["unknown entity in an attribute", '<a b="&nbsp;"/>', 1, /unknown entity/],
    ["reference to a forbidden character", "<a>&#0;</a>", 1, /unknown entity/],
    ["reference outside Unicode", "<a>&#x110000;</a>", 1, /unknown entity/],
    ["forbidden character", "<a>\n\u0001</a>", 2, /forbidden/],
    ["lone “<”", "<a>\n1 < 2</a>", 2, /&lt;/],
    ["unterminated comment", "<a>\n<!-- x </a>", 2, /Unterminated comment/],
    ["“--” in a comment", "<a><!-- a -- b --></a>", 1, /forbidden/],
    ["unterminated CDATA", "<a><![CDATA[x</a>", 1, /Unterminated CDATA/],
    ["“]]>” in a text", "<a>]]></a>", 1, /forbidden/],
    ["crossed closing", "<a>\n<b>\n</a>", 3, /<b> \(line 2\) is not closed/],
    ["closing without opening", "<a/>\n</a>", 2, /closes no tag/],
    ["unclosed tag", "<a>\n<b>\n", 2, /<b> is not closed/],
    ["two roots", "<a/>\n<b/>", 2, /only one root element/],
    ["text after the root", "<a/>\nx", 1, /outside/],
    ["empty document", "\n", 2, /No root element/],
    ["misplaced XML declaration", '\n<?xml version="1.0"?><a/>', 2, /very start/],
  ])("%s", (_, text, line, message) => {
    let caught: unknown;
    try {
      parseXml(text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(XmlError);
    expect(caught).toMatchObject({ line, message: expect.stringMatching(message) });
  });

  it("only throws XmlError on a file truncated at any position", () => {
    const text = readFixture("synthetic.xml");
    let rejected = 0;
    for (let length = 0; length < text.length; length++) {
      try {
        parseXml(text.slice(0, length));
      } catch (error) {
        expect(error).toBeInstanceOf(XmlError);
        rejected++;
      }
    }
    // Only cuts after </dc-workflow> give a complete document.
    expect(rejected).toBe(text.lastIndexOf(">") + 1);
  });
});
