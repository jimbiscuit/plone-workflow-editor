import { describe, expect, it } from "vitest";
import { copyDefinition, skeletonDefinition } from "../../src/core/edit/newWorkflow";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { validate } from "../../src/core/validate/rules";
import { XmlError } from "../../src/core/xml/errors";
import { parseXml } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, readFixture } from "./helpers";

describe("skeleton of a new workflow", () => {
  const text = skeletonDefinition("nouveau_workflow", "\n");
  const document = parseXml(text);
  const workflow = buildWorkflow(document);

  it("reads as a workflow, without any problem", () => {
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

  it("writes the variables byte for byte like the real exports", () => {
    const variables = (xml: string) => xml.slice(xml.indexOf(" <variable "));
    expect(variables(text)).toBe(variables(readFixture("real/ticket_workflow/definition.xml")));
  });

  it("takes the requested line endings", () => {
    expect(skeletonDefinition("a", "\r\n")).toBe(skeletonDefinition("a", "\n").replace(/\n/g, "\r\n"));
  });
});

describe("copy of a workflow", () => {
  const definitions = fixtureVariants.filter(([name]) => name.endsWith("definition.xml") || name.includes("definition.xml ("));

  it("covers the real files", () => {
    expect(definitions.length).toBeGreaterThanOrEqual(fixtureFiles.filter((path) => path.endsWith("definition.xml")).length * 3);
  });

  it.each(definitions)("only changes the root line: %s", (_, read) => {
    const source = read();
    const copy = copyDefinition(source, "copie_workflow");
    const before = source.split("\n");
    const after = copy.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.flatMap((line, at) => (line === before[at] ? [] : [line]));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('<dc-workflow workflow_id="copie_workflow" title="copie_workflow" ');
  });

  it("keeps a title that does not repeat the id", () => {
    const source = '<dc-workflow workflow_id="a" title="Un titre"/>';
    expect(copyDefinition(source, "b")).toBe('<dc-workflow workflow_id="b" title="Un titre"/>');
  });

  it("completes a root without workflow_id, without inventing a title", () => {
    expect(copyDefinition("<dc-workflow/>", "b")).toBe('<dc-workflow workflow_id="b"/>');
  });

  it.each(["<dc-workflow>", '<object name="portal_workflow"/>'])("refuses a source that is not a workflow: %s", (source) => {
    expect(() => copyDefinition(source, "b")).toThrow(XmlError);
  });
});
