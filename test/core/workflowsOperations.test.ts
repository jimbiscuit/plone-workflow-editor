import { describe, expect, it } from "vitest";
import { applyEdits } from "../../src/core/edit/primitives";
import {
  declarationError,
  planWorkflowsOperation,
  typeIdError,
  workflowIdError,
  workflowsImpact,
  type WorkflowsOperation,
} from "../../src/core/edit/workflowsOperations";
import { buildWorkflowTool } from "../../src/core/model/workflows";
import { buildWorkflowsView, groupByWorkflow } from "../../src/core/view/workflowsView";
import { parseXml } from "../../src/core/xml/tree";
import { find, findAll, fixtureVariants, lineNumber, load, withLines } from "./helpers";

const toolOf = (text: string) => buildWorkflowTool(parseXml(text));

const viewOf = (text: string) => {
  const document = parseXml(text);
  return buildWorkflowsView(document, buildWorkflowTool(document));
};

/** Applies operations one after the other, keeping the memory of shapes like the editor. */
function editor(initial: string) {
  const shapes = new Map<string, string>();
  const state = {
    text: initial,
    do(operation: WorkflowsOperation): string {
      const document = parseXml(state.text);
      const plan = planWorkflowsOperation(document, buildWorkflowTool(document), operation, shapes);
      state.text = applyEdits(state.text, plan.edits);
      if (plan.shape) {
        shapes.set(plan.shape.after, plan.shape.before);
      }
      return state.text;
    },
  };
  return state;
}

const run = (text: string, operation: WorkflowsOperation) => editor(text).do(operation);

const assign = (key: string, from: string | null, to: string | null) =>
  ({ type: "assignType", key, from, to }) as const;

describe("real file: the diff of each action", () => {
  const document = load("real/workflows.xml");
  const { text } = document;
  /** Line of the `<type>`; its `<bound-workflow>` is on the next one. */
  const lineOf = (id: string) => lineNumber(text, find(document.root, "type", ["type_id", id]).start);
  const closingBindings = lineNumber(text, find(document.root, "bindings").closeTag!.start);

  it.each([
    ["BuildLicence", "buildlicence_workflow", '     <bound-workflow workflow_id="ticket_workflow" />'],
    ["RoadDecree", "roaddecree_workflow", '     <bound-workflow workflow_id="ticket_workflow"/>'],
  ])("to another workflow: a single line modified (%s)", (id, from, line) => {
    expect(run(text, assign(id, from, "ticket_workflow"))).toBe(withLines(text, lineOf(id) + 1, 1, line));
  });

  it("to “No workflow”: one line removed", () => {
    expect(run(text, assign("Ticket", "ticket_workflow", null))).toBe(withLines(text, lineOf("Ticket") + 1, 1));
  });

  it("deletes an unused workflow: only the line of its declaration", () => {
    const unused = run(text, assign("Ticket", "ticket_workflow", null));
    const declaration = find(document.root, "object", ["name", "ticket_workflow"]).start;
    expect(run(unused, { type: "deleteWorkflow", workflowId: "ticket_workflow" })).toBe(
      withLines(unused, lineNumber(text, declaration), 1),
    );
  });

  it("refuses to delete a workflow a type uses, and names it", () => {
    expect(() => run(text, { type: "deleteWorkflow", workflowId: "ticket_workflow" })).toThrow(
      "“ticket_workflow” is still used by type Ticket: assign them another workflow first.",
    );
  });

  it("from “No workflow”: one line added", () => {
    // A type left without a workflow in the file, without memory of its shape.
    const without = withLines(text, lineOf("Ticket") + 1, 1);
    expect(run(without, assign("Ticket", null, "cu2_workflow"))).toBe(
      withLines(text, lineOf("Ticket") + 1, 1, '     <bound-workflow workflow_id="cu2_workflow" />'),
    );
  });

  it("writes nothing about the original workflow", () => {
    expect(run(text, assign("Ticket", "ticket_workflow", "ticket_workflow"))).toBe(text);
  });

  it("declares a workflow in one line, in the code section", () => {
    const last = find(document.root, "object", ["name", "cu2_workflow"]);
    const result = run(text, { type: "declareWorkflow", workflowId: "nouveau_workflow" });
    expect(result).toBe(
      withLines(text, lineNumber(text, last.start) + 1, 0, ' <object name="nouveau_workflow" meta_type="Workflow"/>'),
    );
    expect(result).toMatch(/nouveau_workflow[^\n]*\n<!-- ##\/code-section/);
  });

  it("adds a type after the last one, then deletes it without a trace", () => {
    const added = run(text, { type: "addType", typeId: "News Item", workflowId: "ticket_workflow" });
    expect(added).toBe(
      withLines(
        text,
        closingBindings,
        0,
        '  <type type_id="News Item">',
        '     <bound-workflow workflow_id="ticket_workflow" />',
        "  </type>",
      ),
    );
    expect(run(added, { type: "removeType", key: "News Item" })).toBe(text);
  });

  it("adds a type without a workflow", () => {
    expect(run(text, { type: "addType", typeId: "N", workflowId: null })).toBe(
      withLines(text, closingBindings, 0, '  <type type_id="N"/>'),
    );
  });

  it("creates <default> at the top of <bindings>, changes it in one line, then removes it", () => {
    const session = editor(text);
    const created = session.do({ type: "setDefault", from: null, to: "cu2_workflow" });
    const first = lineNumber(text, find(document.root, "bindings").start) + 1;
    const block = created.split("\n").slice(first - 1, first + 2);
    expect(block.map((line) => line.trim())).toEqual([
      "<default>",
      '<bound-workflow workflow_id="cu2_workflow" />',
      "</default>",
    ]);
    expect(created).toBe(withLines(text, first, 0, ...block));
    const changed = session.do({ type: "setDefault", from: "cu2_workflow", to: "ticket_workflow" });
    expect(changed).toBe(withLines(created, first + 1, 1, block[1]!.replace("cu2_workflow", "ticket_workflow")));
    expect(session.do({ type: "setDefault", from: "ticket_workflow", to: null })).toBe(text);
  });

  it("deletes a type and keeps the preceding comment", () => {
    const result = run(text, { type: "removeType", key: "EnvClassTwo" });
    expect(result).toBe(withLines(text, lineOf("EnvClassTwo"), 3));
    expect(result).toContain("<!-- use same workflow");
  });

  it("describes what the deletion removes", () => {
    const tool = buildWorkflowTool(document);
    expect(workflowsImpact(tool, { type: "removeType", key: "Ticket" })).toBe("Workflow: ticket_workflow.");
    expect(workflowsImpact(tool, assign("Ticket", "ticket_workflow", null))).toBeNull();
  });

  it.each<[string, WorkflowsOperation]>([
    ["a workflow that is no longer the right one", assign("Ticket", "cu2_workflow", "ticket_workflow")],
    ["a type believed to be without a workflow", assign("Ticket", null, "cu2_workflow")],
    ["un type disparu", assign("Inconnu", null, "cu2_workflow")],
    ["a <default> believed to be present", { type: "setDefault", from: "a", to: null }],
  ])("refuses %s", (_, operation) => {
    expect(() => run(text, operation)).toThrow("This element no longer exists in the XML.");
  });

  it("refuses to declare an already declared workflow", () => {
    expect(() => run(text, { type: "declareWorkflow", workflowId: "cu2_workflow" })).toThrow("is already declared");
  });
});

describe("special cases", () => {
  const text = `<object name='portal_workflow'>
 <object name='a' meta_type='Workflow' />
 <bindings>
  <default remove="x"><bound-workflow workflow_id="a"/></default>
  <type type_id="Attribut" default_chain="true"/>
  <type type_id="Deux">
   <bound-workflow workflow_id="a"/>
   <bound-workflow workflow_id="b"/>
  </type>
  <type type_id="Commentaire">
   <!-- gardé -->
   <bound-workflow workflow_id="a"/>
  </type>
  <type type_id='Simple'>
   <bound-workflow workflow_id='a' />
  </type>
  <type type_id="Auto"/>
  <type type_id="Ligne"><bound-workflow workflow_id="a"/></type>
  <type type_id="Ouvert">
  </type>
 </bindings>
</object>
`;

  it.each<WorkflowsOperation>([
    { type: "setDefault", from: "a", to: "b" },
    { type: "setDefault", from: "a", to: null },
    assign("Attribut", null, "a"),
  ])("leaves read-only what has attributes: $type", (operation) => {
    expect(() => run(text, operation)).toThrow("in the XML");
  });

  it("does not touch a type that has several workflows", () => {
    expect(() => run(text, assign("Deux", "a", "b"))).toThrow("has several workflows");
  });

  it("allows deleting a type with attributes", () => {
    expect(run(text, { type: "removeType", key: "Attribut" })).not.toContain('type_id="Attribut"');
  });

  it("does not erase a comment", () => {
    expect(() => run(text, { type: "removeType", key: "Commentaire" })).toThrow("contains a comment");
  });

  it.each(["Commentaire", "Simple", "Ligne"])("round trip without diff through “No workflow”: %s", (key) => {
    const session = editor(text);
    session.do(assign(key, "a", null));
    expect(session.text).not.toBe(text);
    expect(session.do(assign(key, null, "a"))).toBe(text);
  });

  it.each(["Auto", "Ouvert"])("round trip without diff from an empty type: %s", (key) => {
    const session = editor(text);
    session.do(assign(key, null, "a"));
    expect(session.text).not.toBe(text);
    expect(session.do(assign(key, "a", null))).toBe(text);
    // And once more.
    session.do(assign(key, null, "a"));
    expect(session.do(assign(key, "a", null))).toBe(text);
  });

  it("gets the shape back after several detours", () => {
    const session = editor(text);
    session.do(assign("Simple", "a", null));
    session.do(assign("Simple", null, "b"));
    // The original shape, with its apostrophes: only the value differs.
    expect(session.text).toBe(text.replace("workflow_id='a' />", "workflow_id='b' />"));
    session.do(assign("Simple", "b", "c"));
    session.do(assign("Simple", "c", null));
    expect(session.do(assign("Simple", null, "a"))).toBe(text);
  });

  it("does not use a stale memory if the XML was retouched", () => {
    const session = editor(text);
    session.do(assign("Simple", "a", null));
    session.text = session.text.replace("<type type_id='Simple'>", "<type type_id='Simple'><!-- retouche -->");
    session.do(assign("Simple", null, "a"));
    expect(session.text).toContain("<!-- retouche -->");
  });

  it("writes a new element like its peers", () => {
    const declared = run(text, { type: "declareWorkflow", workflowId: "n" });
    expect(declared).toContain(" <object name='n' meta_type='Workflow' />\n");
  });

  it("creates <bindings> in an empty root, in CRLF", () => {
    const empty = '<?xml version="1.0"?>\r\n<object name="portal_workflow">\r\n </object>\r\n';
    expect(run(empty, { type: "addType", typeId: "N", workflowId: "a" })).toBe(
      '<?xml version="1.0"?>\r\n<object name="portal_workflow">\r\n <bindings>\r\n  <type type_id="N">\r\n' +
        '   <bound-workflow workflow_id="a"/>\r\n  </type>\r\n </bindings>\r\n </object>\r\n',
    );
    const fallback = run(empty, { type: "setDefault", from: null, to: "a" });
    expect(viewOf(fallback).defaultChain?.workflows).toEqual(["a"]);
    const declared = run(empty, { type: "declareWorkflow", workflowId: "a" });
    expect(viewOf(declared).declared).toEqual(["a"]);
  });

  it("declares before <bindings> when nothing is declared", () => {
    const result = run("<object>\n <bindings/>\n</object>\n", { type: "declareWorkflow", workflowId: "a" });
    expect(result).toBe('<object>\n <object name="a" meta_type="Workflow"/>\n <bindings/>\n</object>\n');
  });

  it("escapes a type id", () => {
    const result = run("<object>\n <bindings/>\n</object>", { type: "addType", typeId: 'a"<&', workflowId: null });
    expect(viewOf(result).types[0]!.typeId).toBe('a"<&');
  });

  it("accepts a workflow the file already references, even an unusual one", () => {
    const odd = '<object>\n <object name="Mon Workflow" meta_type="Workflow"/>\n <bindings>\n  <type type_id="t"/>\n </bindings>\n</object>';
    expect(viewOf(run(odd, assign("t", null, "Mon Workflow"))).types[0]!.workflows).toEqual(["Mon Workflow"]);
    expect(() => run(odd, assign("t", null, "Un autre"))).toThrow("Id: ");
  });

  it("checks the inputs", () => {
    const tool = toolOf(text);
    for (const refused of ["", " T2", "T2 ", "Simple", "a\nb"]) {
      expect(typeIdError(tool, refused), JSON.stringify(refused)).toBeDefined();
    }
    expect(typeIdError(tool, "News Item")).toBeUndefined();
    for (const refused of ["", "a b", "é", "a,b", "../a", ".", ".."]) {
      expect(workflowIdError(refused), refused).toBeDefined();
    }
    expect(workflowIdError("b.c-d_1")).toBeUndefined();
    expect(declarationError(tool, "a")).toBe("“a” is already declared.");
    expect(declarationError(tool, "b")).toBeUndefined();
  });
});

describe("deletion of a workflow", () => {
  const remove = (text: string, workflowId = "a") => run(text, { type: "deleteWorkflow", workflowId });
  const tool = (bindings: string, declarations = ' <object name="a" meta_type="Workflow"/>\n') =>
    `<object>\n${declarations} <object name="b" meta_type="Workflow"/>\n <bindings>\n${bindings} </bindings>\n</object>\n`;

  it("removes every declaration of the name", () => {
    const twice = ' <object name="a" meta_type="Workflow"/>\n <object name="a" meta_type="Workflow"/>\n';
    expect(remove(tool("", twice))).toBe(tool("", ""));
  });

  it("is refused while <default> or a chain of several workflows cites it", () => {
    const bindings =
      '  <default>\n   <bound-workflow workflow_id="a"/>\n  </default>\n' +
      '  <type type_id="t">\n   <bound-workflow workflow_id="b"/>\n   <bound-workflow workflow_id="a"/>\n  </type>\n' +
      '  <type type_id="u">\n   <bound-workflow workflow_id="b"/>\n  </type>\n';
    expect(() => remove(tool(bindings))).toThrow("is still used by <default>, type t: ");
  });

  it("does not lose a comment", () => {
    const commented = ' <object name="a" meta_type="Workflow"><!-- why --></object>\n';
    expect(() => remove(tool("", commented))).toThrow("comment");
  });

  it("needs a declaration", () => {
    expect(() => remove(tool("", ""))).toThrow("no longer exists");
  });
});

describe.each(fixtureVariants.filter(([name]) => name.includes("workflows.xml")))("sweep of %s", (_, read) => {
  const text = read();
  const view = viewOf(text);

  it("covers the 32 types, each of which has a single workflow", () => {
    expect(view.types).toHaveLength(findAll(parseXml(text).root, "type").length);
    expect(view.types).toHaveLength(32);
    expect(view.types.every(({ workflows }) => workflows.length === 1)).toBe(true);
  });

  it("each type: to another workflow then back", () => {
    for (const { key, workflows } of view.types) {
      const from = workflows[0]!;
      const to = from === "cu2_workflow" ? "ticket_workflow" : "cu2_workflow";
      const session = editor(text);
      const moved = session.do(assign(key, from, to));
      // A single line changes, and only by the value.
      const changed = moved.split("\n").filter((line, at) => line !== text.split("\n")[at]);
      expect(changed, key).toHaveLength(1);
      expect(session.do(assign(key, to, from)), key).toBe(text);
    }
  });

  it("each type: to “No workflow” then back, directly or through another", () => {
    for (const { key, workflows } of view.types) {
      const from = workflows[0]!;
      const direct = editor(text);
      direct.do(assign(key, from, null));
      expect(direct.do(assign(key, null, from)), key).toBe(text);

      const detour = editor(text);
      detour.do(assign(key, from, null));
      detour.do(assign(key, null, "zz_workflow"));
      detour.do(assign(key, "zz_workflow", from));
      expect(detour.text, key).toBe(text);
      detour.do(assign(key, from, "zz_workflow"));
      detour.do(assign(key, "zz_workflow", null));
      expect(detour.do(assign(key, null, from)), key).toBe(text);
    }
  });

  it("each declaration: deleted once unused, without touching another line", () => {
    for (const { workflowId, types } of groupByWorkflow(view).workflows.filter(({ declared }) => declared)) {
      const session = editor(text);
      for (const { key } of types) {
        session.do(assign(key, workflowId, null));
      }
      const unused = session.text;
      const deleted = session.do({ type: "deleteWorkflow", workflowId });
      expect(viewOf(deleted).declared, workflowId).toEqual(view.declared.filter((name) => name !== workflowId));
      const kept = deleted.split("\n");
      const lines = unused.split("\n");
      const at = lines.findIndex((line, index) => line !== kept[index]);
      expect([...lines.slice(0, at), ...lines.slice(at + 1)], workflowId).toEqual(kept);
    }
  });

  it("keeps line endings and the BOM", () => {
    const session = editor(text);
    session.do({ type: "declareWorkflow", workflowId: "zz" });
    const result = session.do({ type: "addType", typeId: "Nouveau", workflowId: "zz" });
    expect(result.startsWith("﻿")).toBe(text.startsWith("﻿"));
    expect(result.includes("\r\n")).toBe(text.includes("\r\n"));
    expect(/(?<!\r)\n/.test(result)).toBe(!text.includes("\r\n"));
  });
});
