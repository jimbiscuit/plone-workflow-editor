import { describe, expect, it } from "vitest";
import { decodePo, parsePo } from "../../src/core/i18n/po";

const parse = (...lines: string[]) => parsePo(lines.join("\n"));
const texts = (...lines: string[]) => Object.fromEntries([...parse(...lines)].map(([id, { text }]) => [id, text]));

const HEADER = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', ""];

describe("parsePo", () => {
  it("lit les entrées avec la ligne de leur msgid, sans l'en-tête", () => {
    const found = parse(...HEADER, "#. Default: x", "#: fichier.py:3", 'msgid "deposit"', 'msgstr "Dépôt"');
    expect([...found]).toEqual([["deposit", { text: "Dépôt", line: 7 }]]);
  });

  it("assemble les chaînes sur plusieurs lignes", () => {
    expect(texts('msgid ""', '"wait_for_"', '"opinion"', 'msgstr ""', '"En attente "', '"d\'avis"')).toEqual({
      wait_for_opinion: "En attente d'avis",
    });
  });

  it("lit les échappements", () => {
    expect(texts('msgid "a\\"b\\\\c"', 'msgstr "1\\n2\\t3 \\101\\x42 \\"x\\""')).toEqual({
      'a"b\\c': '1\n2\t3 AB "x"',
    });
  });

  it("accepte CRLF et BOM", () => {
    expect([...parsePo('﻿msgid "a"\r\nmsgstr "A"\r\n\r\nmsgid "b"\r\nmsgstr "B"\r\n')]).toEqual([
      ["a", { text: "A", line: 1 }],
      ["b", { text: "B", line: 4 }],
    ]);
  });

  it("sépare des entrées sans ligne vide entre elles", () => {
    expect(texts('msgid "a"', 'msgstr "A"', "#, fuzzy", 'msgid "b"', 'msgstr "B"', 'msgid "c"', 'msgstr "C"')).toEqual({
      a: "A",
      c: "C",
    });
  });

  it("écarte ce que gettext n'emploierait pas pour un msgid sans contexte", () => {
    expect(
      texts(
        'msgid "vide"',
        'msgstr ""',
        "",
        "#, python-format, fuzzy",
        'msgid "douteux"',
        'msgstr "Douteux"',
        "",
        'msgctxt "menu"',
        'msgid "contexte"',
        'msgstr "Contexte"',
        "",
        'msgid "pluriel"',
        'msgid_plural "pluriels"',
        'msgstr[0] "Pluriel"',
        'msgstr[1] "Pluriels"',
        "",
        '#~ msgid "obsolète"',
        '#~ msgstr "Obsolète"',
        "",
        'msgid "gardé"',
        'msgstr "Gardé"',
      ),
    ).toEqual({ gardé: "Gardé" });
  });

  it("saute une entrée mal formée, et elle seule", () => {
    expect(
      texts(
        'msgid "a"',
        'msgstr "guillemet manquant',
        "",
        'msgid "b"',
        "n'importe quoi",
        'msgstr "B"',
        "",
        'msgid "c"',
        'msgstr "une " en trop"',
        "",
        '"chaîne sans mot-clé"',
        "",
        'msgid "d"',
        'msgstr "D"',
      ),
    ).toEqual({ d: "D" });
  });

  it("pour un msgid répété, garde la première entrée utilisable", () => {
    expect(
      texts('msgid "a"', 'msgstr ""', "", 'msgid "a"', 'msgstr "1"', "", 'msgid "a"', 'msgstr "2"'),
    ).toEqual({ a: "1" });
  });
});

describe("decodePo", () => {
  const file = (charset: string) =>
    `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=${charset}\\n"\n\nmsgid "a"\nmsgstr "Été"\n`;
  const decoded = (bytes: Uint8Array) => parsePo(decodePo(bytes)).get("a")?.text;

  it("suit le charset de l'en-tête", () => {
    expect(decoded(Buffer.from(file("UTF-8"), "utf8"))).toBe("Été");
    expect(decoded(Buffer.from(file("ISO-8859-1"), "latin1"))).toBe("Été");
  });

  it("lit en UTF-8 sans charset connu", () => {
    for (const charset of ["CHARSET", "inconnu"]) {
      expect(decoded(Buffer.from(file(charset), "utf8"))).toBe("Été");
    }
    expect(decoded(Buffer.from('﻿msgid "a"\nmsgstr "Été"\n', "utf8"))).toBe("Été");
  });
});
