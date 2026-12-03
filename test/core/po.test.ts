import { describe, expect, it } from "vitest";
import { decodePo, parsePo } from "../../src/core/i18n/po";

const parse = (...lines: string[]) => parsePo(lines.join("\n"));
const texts = (...lines: string[]) => Object.fromEntries([...parse(...lines)].map(([id, { text }]) => [id, text]));

const HEADER = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', ""];

describe("parsePo", () => {
  it("reads the entries with the line of their msgid, without the header", () => {
    const found = parse(...HEADER, "#. Default: x", "#: fichier.py:3", 'msgid "deposit"', 'msgstr "Dépôt"');
    expect([...found]).toEqual([["deposit", { text: "Dépôt", line: 7 }]]);
  });

  it("assembles multi-line strings", () => {
    expect(texts('msgid ""', '"wait_for_"', '"opinion"', 'msgstr ""', '"En attente "', '"d\'avis"')).toEqual({
      wait_for_opinion: "En attente d'avis",
    });
  });

  it("reads escapes", () => {
    expect(texts('msgid "a\\"b\\\\c"', 'msgstr "1\\n2\\t3 \\101\\x42 \\"x\\""')).toEqual({
      'a"b\\c': '1\n2\t3 AB "x"',
    });
  });

  it("accepts CRLF and BOM", () => {
    expect([...parsePo('﻿msgid "a"\r\nmsgstr "A"\r\n\r\nmsgid "b"\r\nmsgstr "B"\r\n')]).toEqual([
      ["a", { text: "A", line: 1 }],
      ["b", { text: "B", line: 4 }],
    ]);
  });

  it("separates entries without an empty line between them", () => {
    expect(texts('msgid "a"', 'msgstr "A"', "#, fuzzy", 'msgid "b"', 'msgstr "B"', 'msgid "c"', 'msgstr "C"')).toEqual({
      a: "A",
      c: "C",
    });
  });

  it("discards what gettext would not use for a msgid without context", () => {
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

  it("skips a malformed entry, and only that one", () => {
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

  it("for a repeated msgid, keeps the first usable entry", () => {
    expect(
      texts('msgid "a"', 'msgstr ""', "", 'msgid "a"', 'msgstr "1"', "", 'msgid "a"', 'msgstr "2"'),
    ).toEqual({ a: "1" });
  });
});

describe("decodePo", () => {
  const file = (charset: string) =>
    `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=${charset}\\n"\n\nmsgid "a"\nmsgstr "Été"\n`;
  const decoded = (bytes: Uint8Array) => parsePo(decodePo(bytes)).get("a")?.text;

  it("follows the header charset", () => {
    expect(decoded(Buffer.from(file("UTF-8"), "utf8"))).toBe("Été");
    expect(decoded(Buffer.from(file("ISO-8859-1"), "latin1"))).toBe("Été");
  });

  it("reads as UTF-8 without a known charset", () => {
    for (const charset of ["CHARSET", "inconnu"]) {
      expect(decoded(Buffer.from(file(charset), "utf8"))).toBe("Été");
    }
    expect(decoded(Buffer.from('﻿msgid "a"\nmsgstr "Été"\n', "utf8"))).toBe("Été");
  });
});
