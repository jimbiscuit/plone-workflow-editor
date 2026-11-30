import { describe, expect, it } from "vitest";
import {
  applyEdits,
  insertChild,
  reindent,
  removeElement,
  setAttr,
  setText,
  type TextEdit,
} from "../../src/core/edit/primitives";
import { XmlError } from "../../src/core/xml/errors";
import { attributeValue, type Element, parseXml, textContent, usualIndent } from "../../src/core/xml/tree";
import { apply, find, findAll, lineNumber, load, readFixture, withLines } from "./helpers";

/** Petit document : `run` reçoit le document et renvoie les modifications. */
function edited(text: string, run: (document: ReturnType<typeof parseXml>) => TextEdit[]): string {
  const document = parseXml(text);
  return apply(document, run(document));
}

describe("applyEdits", () => {
  it("garde l'ordre des insertions faites au même point", () => {
    const edits = [
      { start: 1, end: 2, newText: "Z" },
      { start: 1, end: 1, newText: "x" },
      { start: 1, end: 1, newText: "y" },
    ];
    expect(applyEdits("abc", edits)).toBe("axyZc");
  });

  it.each([
    [[{ start: 0, end: 2, newText: "" }, { start: 1, end: 3, newText: "" }]],
    [[{ start: 0, end: 2, newText: "" }, { start: 1, end: 1, newText: "x" }]],
    [[{ start: 2, end: 9, newText: "" }]],
  ])("refuse les modifications incohérentes", (edits) => {
    expect(() => applyEdits("abc", edits)).toThrow();
  });
});

describe("setAttr", () => {
  it.each<[string, string, string]>([
    ['<a b="1" c="2"/>', "9", '<a b="9" c="2"/>'],
    ["<a b='1'  />", "9", "<a b='9'  />"],
    ['<a b = "1"\n   c="2">x</a>', "9", '<a b = "9"\n   c="2">x</a>'],
    ['<a b="1"/>', `<&"'>`, `<a b="&lt;&amp;&quot;'>"/>`],
    ["<a b='1'/>", `<&"'>`, `<a b='&lt;&amp;"&apos;>'/>`],
    ['<a b="1"/>', "x\ny\tz", '<a b="x&#10;y&#9;z"/>'],
  ])("ne remplace que la valeur de %s", (text, value, expected) => {
    const result = edited(text, ({ root }) => setAttr(root, "b", value));
    expect(result).toBe(expected);
    expect(attributeValue(parseXml(result).root, "b")).toBe(value);
  });

  it.each<[string, string]>([
    ['<a x="1"/>', '<a x="1" b="v"/>'],
    ['<a x="1" />', '<a x="1" b="v" />'],
    ["<a x='1'\n></a>", "<a x='1' b='v'\n></a>"],
    ["<a></a>", '<a b="v"></a>'],
    ["<a />", '<a b="v" />'],
  ])("ajoute un attribut absent à %s", (text, expected) => {
    expect(edited(text, ({ root }) => setAttr(root, "b", "v"))).toBe(expected);
  });

  it("ne change rien si la valeur décodée est la même, quel que soit son échappement", () => {
    const { root } = parseXml('<a b="&#34;x&#x22;"/>');
    expect(setAttr(root, "b", '"x"')).toEqual([]);
  });

  it("refuse un nom d'attribut ou un caractère invalide", () => {
    const { root } = parseXml("<a/>");
    expect(() => setAttr(root, "b c", "v")).toThrow(/Nom d'attribut/);
    expect(() => setAttr(root, "b", "\u0000")).toThrow(/interdit/);
  });
});

describe("setText", () => {
  it.each<[string, string, string]>([
    ["<a>x</a>", "y < z & >", "<a>y &lt; z &amp; &gt;</a>"],
    ["<a>\n  x\n </a>", "y", "<a>\n  y\n </a>"],
    ["<a></a>", "y", "<a>y</a>"],
    ["<a>\n </a>", "y", "<a>y</a>"],
    ["<a/>", "y", "<a>y</a>"],
    ['<a b="1" />', "y", '<a b="1">y</a>'],
    ["<a>x</a>", "", "<a></a>"],
    ["<a><![CDATA[x < 1]]></a>", "x < 2", "<a><![CDATA[x < 2]]></a>"],
    ["<a>\n <![CDATA[ x ]]>\n</a>", "y", "<a>\n <![CDATA[ y ]]>\n</a>"],
    ["<a><![CDATA[x]]></a>", "]]>", "<a>]]&gt;</a>"],
    ["<a>\r\n x\r\n</a>", "1\n2", "<a>\r\n 1\r\n2\r\n</a>"],
  ])("écrit %j", (text, value, expected) => {
    expect(edited(text, (document) => setText(document, document.root, value))).toBe(expected);
  });

  it.each<[string, string]>([
    ["<a>x</a>", "x"],
    ["<a>\n  x\n </a>", "x"],
    ["<a>x</a>", "  x "],
    ["<a>&#233;</a>", "é"],
    ["<a><![CDATA[<]]></a>", "<"],
    ["<a>\n </a>", ""],
    ["<a/>", ""],
    ["<a>\r\n1\r\n2</a>", "1\n2"],
  ])("ne change rien pour %j", (text, value) => {
    const document = parseXml(text);
    expect(setText(document, document.root, value)).toEqual([]);
  });

  it("refuse un élément qui a des enfants ou un commentaire", () => {
    for (const [text, message] of [["<a><b/></a>", /contient des éléments/], ["<a>x<!--c--></a>", /commentaire/]] as const) {
      const document = parseXml(text);
      expect(() => setText(document, document.root, "y")).toThrow(message);
    }
  });
});

describe("insertChild", () => {
  const insert = (text: string, position?: "first" | "last", xml = "<n/>") =>
    edited(text, (document) => insertChild(document, document.root, xml, position));

  it.each<[string, string, string]>([
    ["auto-fermant", "<a/>\n", "<a>\n <n/>\n</a>\n"],
    ["auto-fermant avec attribut", '<a b="1" />', '<a b="1">\n <n/>\n</a>'],
    ["vide sur une ligne", "<a></a>", "<a>\n <n/>\n</a>"],
    ["vide sur deux lignes", "<a>\n</a>", "<a>\n <n/>\n</a>"],
    ["enfant sur la même ligne", "<a><b/></a>", "<a><b/>\n <n/>\n</a>"],
  ])("développe un parent %s", (_, text, expected) => {
    expect(insert(text)).toBe(expected);
  });

  const siblings = "<a>\n  <!-- début -->\n  <b/>\n  <!-- c -->\n  <c/>\n  <!-- fin -->\n</a>\n";

  it.each<[string, "first" | "last" | ["before" | "after", string], number]>([
    ["au début, avant le premier commentaire", "first", 2],
    ["à la fin, après le dernier commentaire", "last", 7],
    ["après un frère, avant le commentaire qui le suit", ["after", "b"], 4],
    ["avant un frère, après le commentaire qui le précède", ["before", "c"], 5],
  ])("insère %s", (_, position, line) => {
    const document = parseXml(siblings);
    const target =
      typeof position === "string"
        ? position
        : ({ [position[0]]: find(document.root, position[1]) } as { before: Element } | { after: Element });
    const result = apply(document, insertChild(document, document.root, "<n/>", target));
    expect(result).toBe(withLines(siblings, line, 0, "  <n/>"));
  });

  it("laisse un commentaire de fin de ligne avec son élément", () => {
    const text = "<a>\n <b/> <!-- sur b -->\n <c/>\n</a>\n";
    const result = edited(text, (d) => insertChild(d, d.root, "<n/>", { after: find(d.root, "b") }));
    expect(result).toBe(withLines(text, 3, 0, " <n/>"));
  });

  it("insère entre deux éléments d'une même ligne", () => {
    const text = "<a><b/><c/></a>";
    expect(edited(text, (d) => insertChild(d, d.root, "<n/>", { after: find(d.root, "b") }))).toBe(
      "<a><b/>\n <n/>\n <c/></a>",
    );
    expect(edited(text, (d) => insertChild(d, d.root, "<n/>", { before: find(d.root, "c") }))).toBe(
      "<a><b/>\n <n/>\n <c/></a>",
    );
  });

  it.each<[string, string, string, string]>([
    ["la plus fréquente", "<a>\n   <b/>\n <b/>\n <b/>\n   <c/>\n</a>", "<b/>", " "],
    ["celle des frères de même nom", "<a>\n   <n/>\n <b/>\n <b/>\n</a>", "<n/>", "   "],
    ["l'habituelle en cas d'égalité", "<a>\n  <b/>\n <c><d/></c>\n  <e/>\n <f/>\n</a>", "<n/>", "  "],
  ])("choisit l'indentation %s", (_, text, xml, indent) => {
    expect(insert(text, "last", xml)).toBe(text.replace("\n</a>", `\n${indent}${xml}\n</a>`));
  });

  it("choisit le frère le plus proche quand aucune règle ne départage", () => {
    // Écart habituel : quatre espaces, absent chez les enfants de <a>.
    const text = "<r>\n<a>\n  <b/>\n   <b/>\n</a>\n<a>\n    <b/>\n    <b/>\n    <b/>\n</a>\n</r>";
    const result = edited(text, (d) => insertChild(d, findAll(d.root, "a")[0]!, "<b/>"));
    expect(result).toBe(withLines(text, 5, 0, "   <b/>"));
  });

  it("indente le fragment sans toucher aux textes, commentaires, CDATA ni attributs", () => {
    const fragment = [
      '<n a="1\n2"',
      '   b="3">',
      " <t>ligne 1",
      "ligne 2</t>",
      " <!-- c1",
      "c2 -->",
      " <d><![CDATA[x",
      "y]]></d>",
      " <e>",
      " </e>",
      "",
      " <f/>",
      "</n>",
    ].join("\n");
    const result = edited("<a>\r\n  <z/>\r\n</a>\r\n", (d) => insertChild(d, d.root, fragment));
    expect(result).toBe(
      [
        "<a>",
        "  <z/>",
        '  <n a="1',
        '2"',
        '     b="3">',
        "   <t>ligne 1",
        "ligne 2</t>",
        "   <!-- c1",
        "c2 -->",
        "   <d><![CDATA[x",
        "y]]></d>",
        "   <e>",
        "   </e>",
        "",
        "   <f/>",
        "  </n>",
        "</a>",
        "",
      ].join("\r\n"),
    );
  });

  it("remplace l'indentation d'origine d'un fragment recopié", () => {
    expect(reindent("<s>\n   <e/>\n  </s>", "  ", "    ", "\n")).toBe("<s>\n     <e/>\n    </s>");
  });

  it("accepte plusieurs éléments et garde l'ordre de deux insertions", () => {
    const text = "<a>\n <z/>\n</a>";
    const result = edited(text, (d) => [
      ...insertChild(d, d.root, "<b/>\n<c/>"),
      ...insertChild(d, d.root, "<d/>"),
    ]);
    expect(result).toBe("<a>\n <z/>\n <b/>\n <c/>\n <d/>\n</a>");
  });

  it("refuse un fragment invalide, un parent avec du texte ou un mauvais frère", () => {
    const document = parseXml("<a><b><c/></b><t>x</t></a>");
    const { root } = document;
    expect(() => insertChild(document, root, "<n>")).toThrow(XmlError);
    expect(() => insertChild(document, root, "texte")).toThrow(/aucun élément/);
    expect(() => insertChild(document, find(root, "t"), "<n/>")).toThrow(/contient du texte/);
    expect(() => insertChild(document, root, "<n/>", { after: find(root, "c") })).toThrow(/n'est pas un enfant/);
  });
});

describe("removeElement", () => {
  it.each<[string, string, string]>([
    ["sa ligne entière", "<a>\n <b/>\n <c/>\n</a>", "<a>\n <c/>\n</a>"],
    ["ses lignes en CRLF", "<a>\r\n <b>\r\n  <x/>\r\n </b>\r\n <c/>\r\n</a>", "<a>\r\n <c/>\r\n</a>"],
    ["sa seule plage si la ligne est partagée", "<a><b/><c/></a>", "<a><c/></a>"],
    ["sa seule plage avant un commentaire", "<a>\n <b/> <!-- x -->\n</a>", "<a>\n  <!-- x -->\n</a>"],
    ["sans le commentaire voisin", "<a>\n <!-- x -->\n <b/>\n</a>", "<a>\n <!-- x -->\n</a>"],
  ])("retire %s", (_, text, expected) => {
    expect(edited(text, (d) => removeElement(d, find(d.root, "b")))).toBe(expected);
  });

  it("refuse la racine", () => {
    const document = parseXml("<a/>");
    expect(() => removeElement(document, document.root)).toThrow(/racine/);
  });
});

describe("fichiers réels : zones irrégulières", () => {
  /** Applique, compare au diff attendu, puis vérifie que la suppression redonne l'original. */
  function expectInsertion(
    path: string,
    locate: (root: Element) => { parent: Element; position?: { after: Element }; beforeLine: number },
    xml: string,
    ...lines: string[]
  ) {
    const document = load(path);
    const { parent, position, beforeLine } = locate(document.root);
    const result = apply(document, insertChild(document, parent, xml, position));
    expect(result).toBe(withLines(document.text, beforeLine, 0, ...lines));

    const after = parseXml(result);
    const added = findAll(after.root, parseXml(xml).root.name).find(
      (element) => lineNumber(result, element.start) === beforeLine,
    )!;
    expect(apply(after, removeElement(after, added))).toBe(document.text);
  }

  const article127 = "real/article127_workflow/definition.xml";
  const closingLine = (path: string, element: Element) => lineNumber(readFixture(path), element.closeTag!.start);

  it("suit les voisins dans l'état obsolete décalé : permission-map", () => {
    expectInsertion(
      article127,
      (root) => {
        const parent = find(root, "state", ["state_id", "obsolete"]);
        return { parent, beforeLine: closingLine(article127, parent) };
      },
      '<permission-map name="Nouvelle" acquired="True">\n</permission-map>',
      '   <permission-map name="Nouvelle" acquired="True">',
      "   </permission-map>",
    );
  });

  it("suit les voisins dans l'état obsolete décalé : exit-transition", () => {
    expectInsertion(
      article127,
      (root) => {
        const parent = find(root, "state", ["state_id", "obsolete"]);
        const after = find(parent, "exit-transition");
        return { parent, position: { after }, beforeLine: lineNumber(readFixture(article127), after.start) + 1 };
      },
      '<exit-transition transition_id="abandon"/>',
      '  <exit-transition transition_id="abandon"/>',
    );
  });

  it("suit les voisins dans l'état obsolete décalé : permission-role", () => {
    expectInsertion(
      article127,
      (root) => {
        const parent = find(find(root, "state", ["state_id", "obsolete"]), "permission-map");
        return { parent, beforeLine: closingLine(article127, parent) };
      },
      "<permission-role>Reader</permission-role>",
      "    <permission-role>Reader</permission-role>",
    );
  });

  it("ne propage pas la ligne mal alignée d'envclassone", () => {
    const path = "real/envclassone_workflow/definition.xml";
    expectInsertion(
      path,
      (root) => {
        const parent = find(find(root, "state"), "permission-map", ["name", "urban: Add UrbanEvent"]);
        return { parent, beforeLine: closingLine(path, parent) };
      },
      "<permission-role>Reader</permission-role>",
      "   <permission-role>Reader</permission-role>",
    );
  });

  const ticket = "real/ticket_workflow/definition.xml";

  it("suit le pas de deux espaces des guard de ticket", () => {
    expectInsertion(
      ticket,
      (root) => {
        const parent = find(find(root, "transition"), "guard");
        return { parent, beforeLine: closingLine(ticket, parent) };
      },
      "<guard-expression>python: 1 &lt; 2</guard-expression>",
      "    <guard-expression>python: 1 &lt; 2</guard-expression>",
    );
  });

  it("applique ce pas dans un guard vide sur deux lignes", () => {
    expectInsertion(
      ticket,
      (root) => {
        const parent = find(find(root, "variable"), "guard");
        return { parent, beforeLine: closingLine(ticket, parent) };
      },
      "<guard-permission>View</guard-permission>",
      "    <guard-permission>View</guard-permission>",
    );
  });
});

describe("fichiers réels : workflows.xml", () => {
  const path = "real/workflows.xml";
  const type = (root: Element, id: string) => find(root, "type", ["type_id", id]);

  it.each<[string, string]>([
    ["BuildLicence", '     <bound-workflow workflow_id="autre_workflow" />'],
    ["RoadDecree", '     <bound-workflow workflow_id="autre_workflow"/>'],
  ])("change le workflow de %s en gardant son style de fermeture", (id, line) => {
    const document = load(path);
    const bound = find(type(document.root, id), "bound-workflow");
    const result = apply(document, setAttr(bound, "workflow_id", "autre_workflow"));
    expect(result).toBe(withLines(document.text, lineNumber(document.text, bound.start), 1, line));
  });

  it("reste dans la section de code en insérant après son dernier élément", () => {
    const document = load(path);
    const last = find(document.root, "object", ["name", "cu2_workflow"]);
    const edits = insertChild(document, document.root, '<object name="n" meta_type="Workflow"/>', { after: last });
    const line = lineNumber(document.text, last.start) + 1;
    expect(apply(document, edits)).toBe(withLines(document.text, line, 0, ' <object name="n" meta_type="Workflow"/>'));
  });

  it("insère un type avec le pas du fichier, sous le commentaire qui précède", () => {
    const document = load(path);
    const step = usualIndent(document, "type", "bound-workflow");
    expect(step).toBe("   ");
    const next = type(document.root, "EnvClassTwo");
    const fragment = `<type type_id="N">\n${step}<bound-workflow workflow_id="n"/>\n</type>`;
    const edits = insertChild(document, find(document.root, "bindings"), fragment, { before: next });
    expect(apply(document, edits)).toBe(
      withLines(
        document.text,
        lineNumber(document.text, next.start),
        0,
        '  <type type_id="N">',
        '     <bound-workflow workflow_id="n"/>',
        "  </type>",
      ),
    );
  });

  it("garde le commentaire en supprimant le type qu'il précède", () => {
    const document = load(path);
    const target = type(document.root, "EnvClassTwo");
    const result = apply(document, removeElement(document, target));
    expect(result).toBe(withLines(document.text, lineNumber(document.text, target.start), 3));
    expect(result).toContain("<!-- use same workflow");
  });

  it("n'écrit rien pour un texte identique", () => {
    const document = parseXml(readFixture("synthetic.xml"));
    const expression = find(document.root, "guard-expression");
    expect(setText(document, expression, textContent(document, expression))).toEqual([]);
  });
});
