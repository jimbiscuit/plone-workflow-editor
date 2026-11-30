import { describe, expect, it } from "vitest";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { uniqueKeys } from "../../src/core/view/keys";
import { buildView, locate, type WorkflowView } from "../../src/core/view/workflowView";
import { parseXml, type XmlDocument } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, load } from "./helpers";

const viewOf = (document: XmlDocument): WorkflowView => buildView(document, buildWorkflow(document));
const real = (name: string) => viewOf(load(`real/${name}/definition.xml`));
const nodeKeys = (view: WorkflowView) => [...view.states, ...view.ghosts].map(({ key }) => key);

const definitions = fixtureFiles.filter((path) => !path.endsWith("workflows.xml"));

describe("uniqueKeys", () => {
  it("numérote les doublons sans prendre un identifiant existant", () => {
    expect(uniqueKeys(["a", "a", "a"])).toEqual(["a", "a#2", "a#3"]);
    expect(uniqueKeys(["a", "a", "a#2"])).toEqual(["a", "a#3", "a#2"]);
    expect(uniqueKeys(["a#2", "a", "a"])).toEqual(["a#2", "a", "a#3"]);
    expect(uniqueKeys(["a", "a#2", "a#2"])).toEqual(["a", "a#2", "a#2#2"]);
  });
});

describe("buildView sur toutes les fixtures", () => {
  it.each(fixtureVariants.filter(([name]) => !name.includes("workflows.xml")))(
    "%s : clés uniques, flèches entre nœuds existants, vue sérialisable",
    (_, read) => {
      const view = viewOf(parseXml(read()));
      const keys = nodeKeys(view);
      expect(new Set(keys).size).toBe(keys.length);
      expect(new Set(view.edges.map(({ key }) => key)).size).toBe(view.edges.length);
      expect(new Set(view.transitions.map(({ key }) => key)).size).toBe(view.transitions.length);
      for (const edge of view.edges) {
        expect(keys).toContain(edge.source);
        expect(keys).toContain(edge.target);
      }
      expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view);
    },
  );

  it.each(definitions)("%s : locate retrouve chaque état et chaque transition", (path) => {
    const document = load(path);
    const workflow = buildWorkflow(document);
    const view = buildView(document, workflow);
    expect(view.states.map(({ key }) => locate(workflow, { kind: "state", key }))).toEqual(
      workflow.states.map(({ source }) => source),
    );
    expect(view.transitions.map(({ key }) => locate(workflow, { kind: "transition", key }))).toEqual(
      workflow.transitions.map(({ source }) => source),
    );
    expect(locate(workflow, { kind: "workflow" })).toBe(document.root);
    expect(locate(workflow, { kind: "state", key: "inconnu" })).toBeUndefined();
  });
});

describe("buildView sur les fichiers réels", () => {
  it.each<[string, number, number, string[], string[]]>([
    [
      "article127_workflow",
      13,
      34,
      ["transition:invalidate_completion", "transition:validate_report_2"],
      ["propose_complete"],
    ],
    ["codt_uniquelicence_workflow", 18, 59, [], ["check_completion"]],
    ["envclassone_workflow", 16, 40, ["state:pre_analysis", "transition:complete"], []],
    ["ticket_workflow", 9, 12, [], []],
  ])("%s : %i états, %i flèches, fantômes et orphelines", (name, states, edges, ghosts, orphans) => {
    const view = real(name);
    expect(view.states).toHaveLength(states);
    expect(view.edges).toHaveLength(edges);
    expect(view.ghosts.map(({ missing, name }) => `${missing}:${name}`).sort()).toEqual(ghosts);
    expect(view.orphanTransitionKeys).toEqual(orphans);
    expect(view.initialStateKey).toBe(view.initialState);
  });

  it("envclassone : deux nœuds « abandoned », la cible est la première occurrence", () => {
    const view = real("envclassone_workflow");
    expect(view.states.filter(({ id }) => id === "abandoned").map(({ key }) => key)).toEqual([
      "abandoned",
      "abandoned#2",
    ]);
    expect(view.edges.map(({ key }) => key).filter((key) => key.startsWith("abandoned"))).toEqual([
      "abandoned>reopen",
      "abandoned#2>reopen",
    ]);
    const abandons = view.edges.filter((edge) => edge.transitionId === "abandon");
    expect(new Set(abandons.map(({ target }) => target))).toEqual(new Set(["abandoned"]));
  });

  it("article127 : signale l'expression du guard et trace les références cassées", () => {
    const view = real("article127_workflow");
    expect(new Set(view.edges.flatMap((edge) => edge.expression ?? []))).toEqual(
      new Set(["python: 'FD' not in here.getProcedureChoice()"]),
    );
    const broken = view.edges.find((edge) => edge.transitionId === "validate_report_2")!;
    expect(broken).toMatchObject({ source: "report_written", transitionKey: null });
    expect(view.ghosts.find(({ key }) => key === broken.target)).toMatchObject({
      missing: "transition",
      name: "validate_report_2",
    });
  });
});

describe("buildView sur les cas limites", () => {
  const view = viewOf(
    parseXml(
      [
        '<dc-workflow initial_state="absent">',
        ' <state state_id="a">',
        '  <exit-transition transition_id="stay"/>',
        '  <exit-transition transition_id="stay"/>',
        '  <exit-transition transition_id="lost"/>',
        '  <exit-transition transition_id="twice"/>',
        " </state>",
        ' <state state_id="?state:nowhere">',
        '  <exit-transition transition_id="lost"/>',
        '  <exit-transition transition_id="gone"/>',
        " </state>",
        ' <transition transition_id="stay" new_state=""/>',
        ' <transition transition_id="lost" new_state="nowhere"/>',
        ' <transition transition_id="twice" new_state="a"><guard><guard-expression> </guard-expression></guard></transition>',
        ' <transition transition_id="twice" new_state="nowhere"/>',
        "</dc-workflow>",
      ].join("\n"),
    ),
  );

  it("new_state vide : une boucle par exit-transition, même répétée", () => {
    expect(view.edges.slice(0, 2)).toMatchObject([
      { key: "a>stay", source: "a", target: "a" },
      { key: "a>stay#2", source: "a", target: "a" },
    ]);
  });

  it("crée un seul fantôme par nom manquant, sans collision avec un état", () => {
    expect(view.ghosts).toEqual([
      { key: "??state:nowhere", missing: "state", name: "nowhere" },
      { key: "?transition:gone", missing: "transition", name: "gone" },
    ]);
  });

  it("lit la première transition en double et liste l'autre comme non montrée", () => {
    expect(view.edges.find((edge) => edge.transitionId === "twice")).toMatchObject({
      target: "a",
      transitionKey: "twice",
      expression: null,
    });
    expect(view.orphanTransitionKeys).toEqual(["twice#2"]);
  });

  it("un initial_state inexistant ne marque aucun nœud", () => {
    expect(view.initialStateKey).toBeNull();
  });

  it("fournit les sections non gérées comme extraits désindentés", () => {
    const synthetic = viewOf(load("synthetic.xml"));
    expect(synthetic.raw).toHaveLength(3);
    expect(synthetic.raw[1]).toBe('<script script_id="after_publish" type="Script (Python)"/>');
    expect(synthetic.raw[0]!.split("\n").slice(0, 2)).toEqual([
      '<worklist worklist_id="reviewer_queue" title="">',
      " <description>File de relecture</description>",
    ]);
    expect(synthetic.raw[0]!.endsWith("\n</worklist>")).toBe(true);
    expect(synthetic.variables[0]!.default).toEqual({ kind: "value", type: "string", text: "none" });
  });
});
