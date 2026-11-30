import { describe, expect, it } from "vitest";
import { parsePo } from "../../src/core/i18n/po";
import {
  ancestorPaths,
  type Catalog,
  pickLanguage,
  translateEntities,
  type TranslationsView,
} from "../../src/core/i18n/translations";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { missingTranslations } from "../../src/core/validate/rules";
import { parseXml } from "../../src/core/xml/tree";
import { lineNumber } from "./helpers";

describe("ancestorPaths", () => {
  const file = "/ws/src/pkg/profiles/default/workflows/demo/definition.xml";

  it("part du dossier du fichier et s'arrête au dossier de travail, inclus", () => {
    expect(ancestorPaths(file, "/ws/src")).toEqual([
      "/ws/src/pkg/profiles/default/workflows/demo",
      "/ws/src/pkg/profiles/default/workflows",
      "/ws/src/pkg/profiles/default",
      "/ws/src/pkg/profiles",
      "/ws/src/pkg",
      "/ws/src",
    ]);
    expect(ancestorPaths(file, "/ws/src/")).toHaveLength(6);
    expect(ancestorPaths("/a/b.xml", "/")).toEqual(["/a", "/"]);
  });

  it("sans dossier de travail, remonte d'un nombre limité de parents", () => {
    expect(ancestorPaths(file, null, 2)).toEqual(ancestorPaths(file, "/ws/src").slice(0, 3));
    expect(ancestorPaths(file, null)).toHaveLength(8);
    expect(ancestorPaths("/definition.xml", null)).toEqual(["/"]);
  });

  it("compare des dossiers entiers", () => {
    // `/ws/sr` n'est pas un parent de `/ws/src/…`.
    expect(ancestorPaths(file, "/ws/sr", 1)).toHaveLength(2);
  });
});

describe("pickLanguage", () => {
  it("préfère le choix, puis le français, puis la première langue", () => {
    expect(pickLanguage(["en", "fr", "nl"], "nl")).toBe("nl");
    expect(pickLanguage(["en", "fr", "nl"], "de")).toBe("fr");
    expect(pickLanguage(["en", "fr_BE"], undefined)).toBe("fr_BE");
    expect(pickLanguage(["de", "frr", "nl"], undefined)).toBe("de");
    expect(pickLanguage([], "fr")).toBeNull();
  });
});

const catalog = (file: string, depth: number, entries: Record<string, string>): Catalog => ({
  file,
  depth,
  domain: file.split("/").pop()!.replace(".po", ""),
  messages: parsePo(
    Object.entries(entries)
      .map(([id, text]) => `msgid "${id}"\nmsgstr "${text}"\n`)
      .join("\n"),
  ),
});

describe("translateEntities", () => {
  const state = (id: string, title: string, key = id) => ({ key, id, title });
  const translate = (entity: ReturnType<typeof state>, ...catalogs: Catalog[]) =>
    translateEntities({ states: [entity], transitions: [] }, catalogs).states[entity.key]!;
  const used = (...args: Parameters<typeof translate>) => translate(...args).hits.map(({ text }) => text);

  it("préfère le dossier le plus proche, même contre le domaine plone", () => {
    expect(used(state("a", "a"), catalog("loin/plone.po", 4, { a: "loin" }), catalog("pres/urban.po", 3, { a: "près" })))
      .toEqual(["près", "loin"]);
  });

  it("dans un même dossier, prend plone puis l'ordre alphabétique", () => {
    const catalogs = ["zeta", "plone", "alpha"].map((name) => catalog(`l/${name}.po`, 1, { a: name }));
    expect(used(state("a", "a"), ...catalogs)).toEqual(["plone", "alpha", "zeta"]);
  });

  it("cherche plus haut un msgid absent du dossier proche", () => {
    const found = translate(
      state("a", "a"),
      catalog("pres/plone.po", 0, { b: "B" }),
      catalog("loin/plone.po", 2, { a: "A" }),
    );
    expect(found.hits).toEqual([{ text: "A", file: "loin/plone.po", line: 1, domain: "plone" }]);
  });

  it("cherche le title tel quel, sans retomber sur l'identifiant ni approcher", () => {
    const po = catalog("l/plone.po", 0, { authorize_licence: "Autoriser", authorize_licence_FT: "Par l'id" });
    expect(translate(state("authorize_licence_FT", "authorize_licence"), po)).toMatchObject({
      msgid: "authorize_licence",
      fromId: false,
      hits: [{ text: "Autoriser" }],
    });
    expect(used(state("authorize_licence", "Authorize_licence"), po)).toEqual([]);
    expect(used(state("x", "authorize_licence "), po)).toEqual([]);
  });

  it("cherche l'identifiant quand le title est vide", () => {
    expect(translate(state("a", ""), catalog("l/plone.po", 0, { a: "A" }))).toMatchObject({
      msgid: "a",
      fromId: true,
      hits: [{ text: "A" }],
    });
  });

  it("range par clé les doublons, et ne prend rien au prototype", () => {
    const found = translateEntities(
      { states: [state("a", "x"), state("a", "y", "a#2")], transitions: [state("t", "constructor")] },
      [catalog("l/plone.po", 0, { y: "Y" })],
    );
    expect(found.states["a"]!.hits).toEqual([]);
    expect(found.states["a#2"]!.hits).toHaveLength(1);
    expect(found.transitions["t"]!.hits).toEqual([]);
  });
});

describe("missingTranslations", () => {
  const text = [
    '<dc-workflow workflow_id="demo" initial_state="a">',
    ' <state state_id="a" title="Début"/>',
    ' <state state_id="b" title="Connu"/>',
    ' <state state_id="c"/>',
    ' <transition transition_id="t" title="Aller" new_state="a"/>',
    "</dc-workflow>",
  ].join("\n");
  const workflow = buildWorkflow(parseXml(text));
  const keyed = (entities: { id: string; title: string }[]) => entities.map(({ id, title }) => ({ key: id, id, title }));
  const translations = (language: string | null, localesFolders: string[] = []): TranslationsView => ({
    languages: language ? [language] : [],
    language,
    localesFolders,
    ...translateEntities(
      { states: keyed(workflow.states), transitions: keyed(workflow.transitions) },
      language ? [catalog("l/plone.po", 0, { Connu: "Connu !" })] : [],
    ),
  });
  const summary = (found: ReturnType<typeof missingTranslations>) =>
    found.map(({ severity, message, ref, range }) => [lineNumber(text, range.start), severity, ref, message]);

  it("signale en erreur chaque état et transition sans traduction, sur leur title", () => {
    expect(summary(missingTranslations(workflow, translations("fr")))).toEqual([
      [2, "error", { kind: "state", key: "a" }, "Traduction introuvable (fr) pour l'état « a » : aucun msgid « Début »."],
      [
        4,
        "error",
        { kind: "state", key: "c" },
        "Traduction introuvable (fr) pour l'état « c » : title vide, aucun msgid égal à l'identifiant.",
      ],
      [
        5,
        "error",
        { kind: "transition", key: "t" },
        "Traduction introuvable (fr) pour la transition « t » : aucun msgid « Aller ».",
      ],
    ]);
    const [first] = missingTranslations(workflow, translations("fr"));
    expect(text.slice(first!.range.start, first!.range.end)).toBe("Début");
  });

  it("sans aucun fichier PO, ne donne qu'une anomalie, sur le workflow", () => {
    expect(summary(missingTranslations(workflow, translations(null)))).toEqual([
      [
        1,
        "error",
        { kind: "workflow" },
        "Aucune traduction : aucun fichier PO trouvé (aucun dossier « locales » près de ce fichier).",
      ],
    ]);
    expect(missingTranslations(workflow, translations(null, ["pkg/locales"]))[0]!.message).toContain("pkg/locales");
  });

  it("suit le réglage de la règle", () => {
    expect(missingTranslations(workflow, translations("fr"), { "missing-translation": "off" })).toEqual([]);
    expect(missingTranslations(workflow, translations("fr"), { "missing-translation": "info" })[0]!.severity).toBe(
      "info",
    );
  });
});
