import { describe, expect, it } from "vitest";
import { attributeValue, parseXml, textContent, usualIndent, walk } from "../../src/core/xml/tree";
import { find, fixtureVariants, load } from "./helpers";

describe("parseXml", () => {
  it.each(fixtureVariants)("donne des plages cohérentes pour %s", (_, read) => {
    const text = read();
    const document = parseXml(text);
    const lines = text.replace(/^﻿/, "").split("\n");
    expect(document.eol).toBe(text.includes("\r\n") ? "\r\n" : "\n");

    for (const element of walk(document.root)) {
      expect(text.startsWith(`<${element.name}`, element.start)).toBe(true);
      expect(element.openTag.start).toBe(element.start);
      expect(element.selfClosing).toBe(element.closeTag === null);
      if (element.closeTag) {
        expect(text.slice(element.closeTag.start, element.closeTag.end)).toMatch(
          new RegExp(`^</${element.name}\\s*>$`),
        );
      }
      expect(element.end).toBe((element.closeTag ?? element.openTag).end);

      let position = element.openTag.end;
      for (const child of element.children) {
        expect(child.start).toBeGreaterThanOrEqual(position);
        position = child.end;
      }
      expect(position).toBeLessThanOrEqual(element.closeTag?.start ?? element.end);

      const line = lines[text.slice(0, element.start).split("\n").length - 1]!;
      expect(element.lineIndent).toBe(/^[ \t]*/.exec(line)![0]);
    }
  });

  it("reste sérialisable en JSON", () => {
    const { root } = load("synthetic.xml");
    expect(JSON.parse(JSON.stringify(root))).toEqual(root);
  });

  it("décode les attributs et les textes comme un parseur XML", () => {
    const document = parseXml('<a b="x\r\n\ty&#10;&#x26;amp;">1\r\n&lt;2<![CDATA[ &amp;\r\n]]></a>');
    expect(attributeValue(document.root, "b")).toBe("x  y\n&amp;");
    expect(textContent(document, document.root)).toBe("1\n<2 &amp;\n");
  });

  it("reproduit l'indentation propre à chaque couple parent-enfant", () => {
    const document = load("real/ticket_workflow/definition.xml");
    expect(usualIndent(document, "state", "permission-map")).toBe(" ");
    expect(usualIndent(document, "guard", "guard-permission")).toBe("  ");
    // Couple absent du fichier : on suit les autres enfants de <guard>.
    expect(usualIndent(document, "guard", "guard-expression")).toBe("  ");
    // Parent absent du fichier : on suit le fichier entier.
    expect(usualIndent(document, "worklist", "match")).toBe(" ");
    expect(find(document.root, "guard").lineIndent).toBe("  ");
  });
});
