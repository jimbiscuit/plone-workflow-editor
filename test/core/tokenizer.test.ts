import { describe, expect, it } from "vitest";
import { XmlError } from "../../src/core/xml/errors";
import { tokenize } from "../../src/core/xml/tokenizer";
import { parseXml } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, readBytes, readFixture } from "./helpers";

describe("aller-retour", () => {
  it.each(fixtureFiles)("redonne les octets de %s", (path) => {
    const text = readFixture(path);
    const rebuilt = tokenize(text)
      .map(({ start, end }) => text.slice(start, end))
      .join("");
    expect(Buffer.from(rebuilt, "utf8").equals(readBytes(path))).toBe(true);
  });

  // La reconstitution réussit presque par construction : on vérifie aussi que
  // chaque plage désigne le bon contenu.
  it.each(fixtureVariants)("découpe correctement %s", (_, read) => {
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

  it("accepte un DOCTYPE, une instruction et un « > » dans un attribut", () => {
    const text = '<?xml version="1.0"?>\n<!DOCTYPE a [ <!ELEMENT a ANY> ]>\n<?pi x?><a b="1>0"/>\n';
    expect(tokenize(text).map(({ type }) => type)).toEqual([
      "pi", "text", "doctype", "text", "pi", "emptyTag", "text",
    ]);
  });
});

describe("erreurs", () => {
  it.each<[string, string, number, RegExp]>([
    ["balise ouvrante non terminée", "<a>\n<b", 2, /non terminée/],
    ["guillemet non fermé", '<a>\n<b c="1/>\n</a>', 2, /non terminée/],
    ["guillemet oublié avant une autre balise", '<a>\n<b c="1/>\n<d e="2"/>\n</a>', 2, /sans valeur|mal formée|guillemet/],
    ["attribut sans guillemets", "<a>\n<b c=1/></a>", 2, /sans guillemets/],
    ["attribut sans valeur", "<a\n b/>", 2, /sans valeur/],
    ["attributs collés", '<a b="1"c="2"/>', 1, /mal formée/],
    ["attribut en double", '<a b="1"\n b="2"/>', 2, /en double/],
    ["« & » isolé", "<a>\n\nA & B</a>", 3, /entité inconnue/],
    ["entité inconnue dans un attribut", '<a b="&nbsp;"/>', 1, /entité inconnue/],
    ["référence vers un caractère interdit", "<a>&#0;</a>", 1, /entité inconnue/],
    ["référence hors d'Unicode", "<a>&#x110000;</a>", 1, /entité inconnue/],
    ["caractère interdit", "<a>\n\u0001</a>", 2, /interdit/],
    ["« < » isolé", "<a>\n1 < 2</a>", 2, /&lt;/],
    ["commentaire non terminé", "<a>\n<!-- x </a>", 2, /Commentaire non terminé/],
    ["« -- » dans un commentaire", "<a><!-- a -- b --></a>", 1, /interdit/],
    ["CDATA non terminé", "<a><![CDATA[x</a>", 1, /CDATA non terminé/],
    ["« ]]> » dans un texte", "<a>]]></a>", 1, /interdit/],
    ["fermeture croisée", "<a>\n<b>\n</a>", 3, /<b> \(ligne 2\) n'est pas fermé/],
    ["fermeture sans ouverture", "<a/>\n</a>", 2, /ne ferme aucune balise/],
    ["balise non fermée", "<a>\n<b>\n", 2, /<b> n'est pas fermé/],
    ["deux racines", "<a/>\n<b/>", 2, /un seul élément racine/],
    ["texte après la racine", "<a/>\nx", 1, /en dehors/],
    ["document vide", "\n", 2, /Aucun élément racine/],
    ["déclaration XML mal placée", '\n<?xml version="1.0"?><a/>', 2, /tout début/],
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

  it("ne lève que des XmlError sur un fichier tronqué à n'importe quelle position", () => {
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
    // Seules les coupures après </dc-workflow> donnent un document complet.
    expect(rejected).toBe(text.lastIndexOf(">") + 1);
  });
});
