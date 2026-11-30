import { describe, expect, it } from "vitest";
import { copyDefinition, skeletonDefinition } from "../../src/core/edit/newWorkflow";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { validate } from "../../src/core/validate/rules";
import { XmlError } from "../../src/core/xml/errors";
import { parseXml } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, readFixture } from "./helpers";

describe("squelette d'un nouveau workflow", () => {
  const text = skeletonDefinition("nouveau_workflow", "\n");
  const document = parseXml(text);
  const workflow = buildWorkflow(document);

  it("se lit comme un workflow, sans aucune anomalie", () => {
    expect(workflow).toMatchObject({
      id: "nouveau_workflow",
      title: "nouveau_workflow",
      stateVariable: "review_state",
      initialState: "creation",
      managerBypass: false,
    });
    expect(workflow.states.map(({ id }) => id)).toEqual(["creation"]);
    expect(workflow.transitions).toEqual([]);
    expect(workflow.permissions).toEqual([]);
    expect(validate(document, workflow)).toEqual([]);
  });

  it("écrit les variables à l'octet près comme les vrais exports", () => {
    const variables = (xml: string) => xml.slice(xml.indexOf(" <variable "));
    expect(variables(text)).toBe(variables(readFixture("real/ticket_workflow/definition.xml")));
  });

  it("prend les fins de ligne demandées", () => {
    expect(skeletonDefinition("a", "\r\n")).toBe(skeletonDefinition("a", "\n").replace(/\n/g, "\r\n"));
  });
});

describe("copie d'un workflow", () => {
  const definitions = fixtureVariants.filter(([name]) => name.endsWith("definition.xml") || name.includes("definition.xml ("));

  it("porte sur les vrais fichiers", () => {
    expect(definitions.length).toBeGreaterThanOrEqual(fixtureFiles.filter((path) => path.endsWith("definition.xml")).length * 3);
  });

  it.each(definitions)("ne change que la ligne de la racine : %s", (_, read) => {
    const source = read();
    const copy = copyDefinition(source, "copie_workflow");
    const before = source.split("\n");
    const after = copy.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.flatMap((line, at) => (line === before[at] ? [] : [line]));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('<dc-workflow workflow_id="copie_workflow" title="copie_workflow" ');
  });

  it("garde un title qui ne répète pas l'identifiant", () => {
    const source = '<dc-workflow workflow_id="a" title="Un titre"/>';
    expect(copyDefinition(source, "b")).toBe('<dc-workflow workflow_id="b" title="Un titre"/>');
  });

  it("complète une racine sans workflow_id, sans inventer de title", () => {
    expect(copyDefinition("<dc-workflow/>", "b")).toBe('<dc-workflow workflow_id="b"/>');
  });

  it.each(["<dc-workflow>", '<object name="portal_workflow"/>'])("refuse une source qui n'est pas un workflow : %s", (source) => {
    expect(() => copyDefinition(source, "b")).toThrow(XmlError);
  });
});
