import { describe, expect, it } from "vitest";
import type { TranslationsView } from "../../src/core/i18n/translations";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { graphTargets, searchGraph } from "../../src/core/view/graphSearch";
import { buildView } from "../../src/core/view/workflowView";
import { parseXml } from "../../src/core/xml/tree";

const document = parseXml(`<dc-workflow workflow_id="w" initial_state="draft">
 <state state_id="draft" title="Brouillon">
  <exit-transition transition_id="publish"/>
  <exit-transition transition_id="abandon"/>
 </state>
 <state state_id="published" title="Publié">
  <exit-transition transition_id="abandon"/>
  <exit-transition transition_id="touch"/>
  <exit-transition transition_id="lost"/>
 </state>
 <state state_id="abandoned" title="Abandonné"/>
 <state state_id="abandoned" title="Abandonné (copie)"/>
 <transition transition_id="publish" new_state="published" title="Publier"/>
 <transition transition_id="abandon" new_state="abandoned" title="Abandonner"/>
 <transition transition_id="touch" new_state="" title="Actualiser"/>
 <transition transition_id="orphan" new_state="draft" title="Jamais proposée"/>
</dc-workflow>
`);
const view = buildView(document, buildWorkflow(document));

const translations: TranslationsView = {
  languages: ["nl"],
  language: "nl",
  localesFolders: ["locales"],
  states: { draft: { msgid: "Brouillon", fromId: false, hits: [{ text: "Ontwerp", file: "a.po", line: 1, domain: "plone" }] } },
  transitions: { publish: { msgid: "Publier", fromId: false, hits: [] } },
};

const found = (text: string, shown: TranslationsView | null = null) =>
  searchGraph(view, shown, text).map(({ ref }) => `${ref.kind}:${ref.key}`);

describe("searchGraph", () => {
  it("ne rend rien sans texte", () => {
    expect(found("")).toEqual([]);
    expect(found("   ")).toEqual([]);
  });

  it("cherche les identifiants et les titres, sans casse ni accents", () => {
    expect(found("BROUIL")).toEqual(["state:draft"]);
    expect(found("publie")).toEqual(["state:published", "transition:publish"]);
    expect(found(" jamais ")).toEqual(["transition:orphan"]);
    expect(found("zzz")).toEqual([]);
  });

  it("place d'abord les identifiants qui commencent par le texte, puis ceux qui le contiennent, puis les titres", () => {
    // « a » : au début de trois identifiants, au milieu de « draft » et « orphan », puis dans un titre seul.
    expect(found("a")).toEqual([
      "state:abandoned",
      "state:abandoned#2",
      "transition:abandon",
      "state:draft",
      "transition:orphan",
      "transition:touch",
    ]);
  });

  it("cherche aussi la traduction chargée, et la donne", () => {
    expect(found("ontw")).toEqual([]);
    expect(found("ontw", translations)).toEqual(["state:draft"]);
    expect(searchGraph(view, translations, "ontw")[0]).toMatchObject({
      id: "draft",
      title: "Brouillon",
      translation: "Ontwerp",
    });
    expect(searchGraph(view, translations, "publish")[1]!.translation).toBeUndefined();
  });
});

describe("graphTargets", () => {
  it("cadre le nœud d'un état, doublon compris", () => {
    expect(graphTargets(view, { kind: "state", key: "abandoned#2" })).toEqual(["abandoned#2"]);
  });

  it("cadre les sources et les cibles des flèches d'une transition, chacune une fois", () => {
    expect(graphTargets(view, { kind: "transition", key: "abandon" })).toEqual(["draft", "abandoned", "published"]);
    expect(graphTargets(view, { kind: "transition", key: "touch" })).toEqual(["published"]);
  });

  it("ne cadre rien pour une orpheline, le workflow ou un élément disparu", () => {
    expect(graphTargets(view, { kind: "transition", key: "orphan" })).toEqual([]);
    expect(graphTargets(view, { kind: "workflow" })).toEqual([]);
    expect(graphTargets(view, { kind: "state", key: "disparu" })).toEqual([]);
  });
});
