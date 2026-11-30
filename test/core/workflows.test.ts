import { describe, expect, it } from "vitest";
import { buildWorkflowTool } from "../../src/core/model/workflows";
import { buildWorkflowsView, citedWorkflows, groupByWorkflow } from "../../src/core/view/workflowsView";
import { parseXml, walk } from "../../src/core/xml/tree";
import { findAll, load } from "./helpers";

const viewOf = (text: string) => {
  const document = parseXml(text);
  return buildWorkflowsView(document, buildWorkflowTool(document));
};

describe("fichier réel : workflows.xml", () => {
  const document = load("real/workflows.xml");
  const tool = buildWorkflowTool(document);
  const view = buildWorkflowsView(document, tool);
  const chainOf = (typeId: string) => view.types.find((type) => type.typeId === typeId)?.workflows;

  it("lit tous les types et toutes les déclarations, dans l'ordre", () => {
    expect(view.types).toHaveLength(findAll(document.root, "type").length);
    expect(view.declared).toHaveLength(findAll(document.root, "object").length - 1);
    expect(view.types.slice(0, 2).map(({ typeId }) => typeId)).toEqual(["BuildLicence", "CODT_BuildLicence"]);
    // Les déclarations des sections `##code-section` comptent comme les autres.
    expect(view.declared).toContain("cu2_workflow");
  });

  it("ne perd aucun <bound-workflow>", () => {
    const written = [...walk(document.root)].filter(({ name }) => name === "bound-workflow");
    expect(view.types.flatMap(({ workflows }) => workflows)).toHaveLength(written.length);
    expect(tool.raw).toEqual([]);
  });

  it("lit les chaînes, sans <default> ni doublon", () => {
    expect(chainOf("CODT_Article127")).toEqual(["article127_workflow"]);
    expect(view.defaultChain).toBeNull();
    expect(view.types.every(({ duplicate, attributes }) => !duplicate && attributes.length === 0)).toBe(true);
  });

  it("cite un workflow lié sans être déclaré", () => {
    expect(view.declared).not.toContain("activation_workflow");
    const cited = citedWorkflows(view);
    expect(cited).toContain("activation_workflow");
    expect(new Set(cited).size).toBe(cited.length);
  });
});

describe("cas écrits à la main", () => {
  const view = viewOf(`<object name="portal_workflow">
 <object name="a" meta_type="Workflow"/>
 <bindings>
  <default default_chain='x'>
   <bound-workflow workflow_id="a"/>
  </default>
  <type type_id="News Item">
   <bound-workflow workflow_id="a"/>
   <bound-workflow workflow_id="b&amp;c"/>
   <inconnu/>
  </type>
  <type type_id="Vide"/>
  <type type_id="Vide" remove="True"></type>
 </bindings>
 <bindings><type type_id="Ignoré"/></bindings>
</object>`);

  it("lit <default> et garde les attributs inconnus tels qu'écrits", () => {
    expect(view.defaultChain).toEqual({ workflows: ["a"], attributes: ["default_chain='x'"] });
  });

  it("lit une chaîne multiple, vide, et marque tous les doublons", () => {
    expect(view.types).toEqual([
      { key: "News Item", typeId: "News Item", duplicate: false, workflows: ["a", "b&c"], attributes: [] },
      { key: "Vide", typeId: "Vide", duplicate: true, workflows: [], attributes: [] },
      { key: "Vide#2", typeId: "Vide", duplicate: true, workflows: [], attributes: ['remove="True"'] },
    ]);
  });

  it("garde les éléments non gérés, dont un second <bindings>", () => {
    const tool = buildWorkflowTool(parseXml('<object><bindings><x/><type type_id="t"/></bindings><bindings/></object>'));
    expect(tool.raw.map(({ name }) => name)).toEqual(["bindings", "x"]);
    expect(tool.types).toHaveLength(1);
  });

  it("accepte un fichier sans <bindings>", () => {
    expect(viewOf('<object name="portal_workflow"/>')).toEqual({ declared: [], defaultChain: null, types: [] });
  });

  it("refuse un autre élément racine", () => {
    expect(() => viewOf("<?xml version='1.0'?>\n<workflows/>")).toThrowError(
      expect.objectContaining({ line: 2, message: "L'élément racine est <workflows>, <object> attendu." }),
    );
  });
});

describe("classement par workflow", () => {
  const document = load("real/workflows.xml");
  const view = buildWorkflowsView(document, buildWorkflowTool(document));
  const groups = groupByWorkflow(view);
  const typesOf = (id: string) =>
    groups.workflows.find(({ workflowId }) => workflowId === id)?.types.map(({ typeId }) => typeId);

  it("place chacun des types une seule fois, dans l'ordre du fichier", () => {
    const placed = groups.workflows.flatMap(({ types }) => types.map(({ key }) => key));
    expect([...placed].sort()).toEqual(view.types.map(({ key }) => key).sort());
    expect(groups.unbound).toEqual([]);
    expect(groups.several).toEqual([]);
    expect(typesOf("urban_licence_workflow")).toEqual([
      "CODT_IntegratedLicence",
      "EnvClassBordering",
      "IntegratedLicence",
    ]);
  });

  it("donne un bloc à chaque workflow, déclaré ou lié, par ordre alphabétique", () => {
    const ids = groups.workflows.map(({ workflowId }) => workflowId);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    expect(new Set(ids)).toEqual(new Set(citedWorkflows(view)));
    expect(groups.workflows.find(({ workflowId }) => workflowId === "activation_workflow")?.declared).toBe(false);
  });

  it("met à part les types sans workflow ou à plusieurs, et garde un bloc vide", () => {
    const special = groupByWorkflow(
      viewOf(`<object>
 <object name="vide" meta_type="Workflow"/>
 <bindings>
  <default><bound-workflow workflow_id="d"/></default>
  <type type_id="Rien"/>
  <type type_id="Deux"><bound-workflow workflow_id="a"/><bound-workflow workflow_id="b"/></type>
  <type type_id="Un" remove="True"><bound-workflow workflow_id="a"/></type>
 </bindings>
</object>`),
    );
    expect(special.workflows.map(({ workflowId, types }) => [workflowId, types.map(({ typeId }) => typeId)])).toEqual([
      ["a", ["Un"]],
      ["b", []],
      ["d", []],
      ["vide", []],
    ]);
    expect(special.unbound.map(({ typeId }) => typeId)).toEqual(["Rien"]);
    expect(special.several.map(({ typeId }) => typeId)).toEqual(["Deux"]);
    expect(special.defaultWorkflow).toBe("d");
  });

  it("n'a pas de workflow par défaut si <default> en a plusieurs ou aucun", () => {
    expect(groups.defaultWorkflow).toBeNull();
    expect(groupByWorkflow(viewOf("<object><bindings><default/></bindings></object>")).defaultWorkflow).toBeNull();
  });
});
