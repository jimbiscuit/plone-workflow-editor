import { describe, expect, it } from "vitest";
import { graphOverlay, interleave, mergeWorkflowGroups } from "../../src/core/diff/display";
import { cellKey } from "../../src/core/diff/types";
import { type DiffSide, diffWorkflow } from "../../src/core/diff/workflowDiff";
import { diffWorkflowsTool, type ToolSide } from "../../src/core/diff/workflowsDiff";
import { type Operation, planOperation } from "../../src/core/edit/operations";
import { applyEdits } from "../../src/core/edit/primitives";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { buildWorkflowTool } from "../../src/core/model/workflows";
import { buildView } from "../../src/core/view/workflowView";
import { buildWorkflowsView } from "../../src/core/view/workflowsView";
import { parseXml } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, readFixture } from "./helpers";

const side = (text: string): DiffSide => {
  const document = parseXml(text);
  const workflow = buildWorkflow(document);
  return { document, workflow, view: buildView(document, workflow) };
};

const toolSide = (text: string): ToolSide => {
  const document = parseXml(text);
  const tool = buildWorkflowTool(document);
  return { document, tool, view: buildWorkflowsView(document, tool) };
};

const diff = (before: string, after: string) => diffWorkflow(side(before), side(after));

const edit = (text: string, ...operations: Operation[]): string =>
  operations.reduce((current, operation) => {
    const { document, workflow } = side(current);
    return applyEdits(current, planOperation(document, workflow, operation).edits);
  }, text);

const BASE = `<?xml version="1.0"?>
<dc-workflow workflow_id="w" title="W" state_variable="review_state" initial_state="draft">
 <permission>View</permission>
 <permission>Edit</permission>
 <state state_id="draft" title="Draft">
  <exit-transition transition_id="publish"/>
  <permission-map name="View" acquired="False">
   <permission-role>Manager</permission-role>
   <permission-role>Owner</permission-role>
  </permission-map>
 </state>
 <state state_id="published" title="Published">
  <exit-transition transition_id="retract"/>
 </state>
 <transition transition_id="publish" title="Publish" new_state="published" trigger="USER">
  <guard>
   <guard-role>Manager</guard-role>
  </guard>
 </transition>
 <transition transition_id="retract" title="Retract" new_state="draft" trigger="USER"/>
 <transition transition_id="alone" title="Alone" new_state="" trigger="USER"/>
 <variable variable_id="action" for_status="True">
  <default><value type="string">none</value></default>
 </variable>
 <script script_id="s" type="Script (Python)"/>
</dc-workflow>
`;

const TOOL_FILES = fixtureFiles.filter((path) => path.endsWith("workflows.xml"));
const DEFINITIONS = fixtureVariants.filter(([name]) => !name.includes("workflows.xml"));

describe("without changes", () => {
  it.each(DEFINITIONS)("%s, against its LF version", (name, text) => {
    const original = readFixture(name.replace(/ \(.*\)$/, ""));
    expect(diff(original, text())).toBeNull();
  });

  it.each(TOOL_FILES)("%s, in CRLF with BOM", (path) => {
    const text = readFixture(path);
    const other = "﻿" + text.replace(/^﻿/, "").replace(/\r?\n/g, "\r\n");
    expect(diffWorkflowsTool(toolSide(text), toolSide(other))).toBeNull();
  });

  it("ignores formatting, comments and equivalent writings", () => {
    const after = BASE.replace('title="W"', "title='&#87;'")
      .replace("<permission>View</permission>", "<!-- vue --><permission>\n   View\n </permission>")
      .replace('acquired="False"', "acquired='false'")
      .replace('<script script_id="s" type="Script (Python)"/>', "<script type='Script (Python)'   script_id='s'></script>")
      .replace("<guard-role>Manager</guard-role>", "<guard-role><![CDATA[Manager]]></guard-role>")
      .replace(/^ +/gm, "\t");
    expect(diff(BASE, after)).toBeNull();
  });

  it("ignores reordering", () => {
    const states = /( <state state_id="draft"[\s\S]*?<\/state>\n)( <state state_id="published"[\s\S]*?<\/state>\n)/;
    const after = BASE.replace(states, "$2$1")
      .replace(" <permission>View</permission>\n <permission>Edit</permission>", " <permission>Edit</permission>\n <permission>View</permission>")
      .replace(
        "<permission-role>Manager</permission-role>\n   <permission-role>Owner</permission-role>",
        "<permission-role>Owner</permission-role>\n   <permission-role>Manager</permission-role>",
      );
    expect(after).not.toBe(BASE);
    expect(diff(BASE, after)).toBeNull();
  });
});

describe("definition.xml", () => {
  it("marks everything as added without a committed version", () => {
    const result = diffWorkflow(null, side(BASE))!;
    expect(result.workflow?.kind).toBe("added");
    expect(Object.values(result.states).map(({ kind }) => kind)).toEqual(["added", "added"]);
    expect(Object.keys(result.edges)).toEqual(["draft>publish", "published>retract"]);
    expect(result.permissions.added).toEqual(["View", "Edit"]);
    expect(result.cells).toEqual({});
  });

  it("gives the old value of a modified field", () => {
    const result = diff(BASE, edit(BASE, { type: "setState", key: "draft", changes: { title: "Brouillon" } }))!;
    expect(result.states).toMatchObject({ draft: { kind: "modified", fields: { title: "Draft" } } });
    expect(result.workflow).toBeNull();
    expect(result.edges).toEqual({});
  });

  it("marks the arrows of a modified transition, and the lists of its guard", () => {
    const after = edit(BASE, {
      type: "setTransition",
      key: "publish",
      changes: { title: "Publier", guard: { roles: ["Reviewer"] } },
    });
    const result = diff(BASE, after)!;
    expect(result.transitions.publish).toMatchObject({
      fields: { title: "Publish" },
      lists: { "guard.roles": { added: ["Reviewer"], removed: ["Manager"] } },
    });
    expect(result.edges).toEqual({ "draft>publish": "modified" });
    expect(result.states).toEqual({});
  });

  it("separates deleted elements, with the neighbor they followed", () => {
    const result = diff(BASE, edit(BASE, { type: "deleteState", key: "published" }))!;
    expect(result.deleted.states).toMatchObject([{ key: "published", after: "draft" }]);
    expect(result.deleted.edges.map(({ key }) => key)).toEqual(["published>retract"]);
    // `publish` now leads to a missing state: its arrow is modified.
    expect(result.edges).toEqual({ "draft>publish": "modified" });
    expect(result.states).toEqual({});
  });

  it("does not color a state of which only an arrow changes", () => {
    const result = diff(BASE, edit(BASE, { type: "deleteExit", edge: "published>retract" }))!;
    expect(result.states).toEqual({});
    expect(result.deleted.edges).toHaveLength(1);
    expect(result.deleted.transitions).toEqual([]);
  });

  it("follows a deleted transition, orphan or not", () => {
    const result = diff(BASE, edit(BASE, { type: "deleteTransition", key: "alone" }))!;
    expect(result.deleted.transitions).toMatchObject([{ key: "alone", after: "retract", orphan: true }]);
    expect(result.deleted.edges).toEqual([]);
  });

  it("compares permissions cell by cell", () => {
    const after = edit(BASE, {
      type: "setPermissionMaps",
      cells: [
        { stateKey: "draft", permission: "View", value: { acquired: false, roles: ["Manager", "Reader"] } },
        { stateKey: "published", permission: "Edit", value: { acquired: true, roles: [] } },
      ],
    });
    const result = diff(BASE, after)!;
    expect(result.cells[cellKey("draft", "View")]).toMatchObject({
      kind: "modified",
      before: { acquired: false, roles: ["Manager", "Owner"] },
    });
    expect(result.cells[cellKey("published", "Edit")]).toMatchObject({ kind: "added", before: null });
    expect(Object.keys(result.states)).toEqual(["draft", "published"]);

    const removed = diff(after, BASE)!;
    expect(removed.cells[cellKey("published", "Edit")]).toMatchObject({ kind: "deleted" });
    expect(removed.deleted.rows).toEqual([]);
  });

  it("reports managed permissions and disappeared rows", () => {
    const after = edit(BASE, { type: "removePermission", name: "Edit", removeMaps: false });
    const result = diff(BASE, after)!;
    expect(result.permissions.deleted).toEqual([{ item: "Edit", after: "View" }]);
    expect(result.deleted.rows).toEqual([{ item: "Edit", after: "View" }]);
    expect(result.workflow?.kind).toBe("modified");
  });

  it("compares variables", () => {
    const after = edit(BASE, {
      type: "setVariable",
      key: "action",
      changes: { forCatalog: true, default: { text: "x" } },
    });
    const result = diff(BASE, after)!;
    expect(result.variables.action?.fields).toEqual({ forCatalog: "False", "default.text": "none" });
    expect(result.workflow?.kind).toBe("modified");
  });

  it("reports an unmanaged element as removed then added", () => {
    const result = diff(BASE, BASE.replace('script_id="s"', 'script_id="t"'))!;
    expect(result.workflow?.raw).toEqual({
      added: [0],
      removed: ['<script script_id="s" type="Script (Python)"/>'],
    });
  });

  it("recognizes the rename of a state, without marking the updated references", () => {
    const result = diff(BASE, edit(BASE, { type: "renameState", key: "draft", id: "private" }))!;
    expect(result.states).toMatchObject({ private: { kind: "modified", renamedFrom: "draft", fields: {} } });
    expect(result.transitions).toEqual({});
    expect(result.edges).toEqual({});
    expect(result.workflow).toBeNull();
    expect(result.deleted.states).toEqual([]);
    expect(result.deleted.edges).toEqual([]);
  });

  it("recognizes the rename of a transition", () => {
    const result = diff(BASE, edit(BASE, { type: "renameTransition", key: "publish", id: "submit" }))!;
    expect(result.transitions).toMatchObject({ submit: { renamedFrom: "publish", fields: {} } });
    // The arrow is all the graph shows of the transition.
    expect(result.edges).toEqual({ "draft>submit": "modified" });
    expect(result.states).toEqual({});
    expect(result.deleted.edges).toEqual([]);
    expect(result.deleted.transitions).toEqual([]);
  });

  it("recognizes a state and a transition renamed together", () => {
    const after = edit(
      BASE,
      { type: "renameState", key: "published", id: "online" },
      { type: "renameTransition", key: "publish", id: "submit" },
    );
    const result = diff(BASE, after)!;
    expect(result.states).toMatchObject({ online: { renamedFrom: "published" } });
    expect(result.transitions).toMatchObject({ submit: { renamedFrom: "publish" } });
    expect(result.edges).toEqual({ "draft>submit": "modified" });
    expect(result.deleted.edges).toEqual([]);
  });

  it("does not guess a rename that comes with another change", () => {
    const after = edit(
      BASE,
      { type: "renameState", key: "draft", id: "private" },
      { type: "setState", key: "private", changes: { title: "Privé" } },
    );
    const result = diff(BASE, after)!;
    expect(result.states.private?.kind).toBe("added");
    expect(result.deleted.states.map(({ key }) => key)).toEqual(["draft"]);
  });

  it("does not choose between two candidates", () => {
    const twins = BASE.replace(
      " <transition transition_id=\"publish\"",
      ' <state state_id="a" title="X"/>\n <transition transition_id="publish"',
    );
    const after = twins.replace('<state state_id="a" title="X"/>', '<state state_id="b" title="X"/>\n <state state_id="c" title="X"/>');
    const result = diff(twins, after)!;
    expect(Object.values(result.states).map(({ kind }) => kind)).toEqual(["added", "added"]);
    expect(result.deleted.states).toHaveLength(1);
  });

  it("matches duplicate ids by their rank", () => {
    const doubled = BASE.replace(
      " <transition transition_id=\"publish\"",
      ' <state state_id="draft" title="Second"/>\n <transition transition_id="publish"',
    );
    const result = diff(BASE, doubled)!;
    expect(result.states).toMatchObject({ "draft#2": { kind: "added" } });
    expect(result.states.draft).toBeUndefined();
  });
});

describe("display of deletions", () => {
  it("puts elements back after their neighbor", () => {
    const shown = interleave(
      ["a", "b"],
      [
        { item: "x", after: null },
        { item: "y", after: "a" },
        { item: "z", after: "a" },
        { item: "b", after: "a" },
        { item: "w", after: "disparu" },
      ],
      (item) => item,
    );
    expect(shown.map(({ key, deleted }) => (deleted ? `-${key}` : key))).toEqual(["-x", "-w", "a", "-y", "-z", "b"]);
  });

  it("turns the ghost of a state still targeted, without adding one", () => {
    const after = edit(BASE, { type: "deleteState", key: "published" });
    const view = side(after).view;
    const overlay = graphOverlay(view, diff(BASE, after));
    expect([...overlay.deletedGhosts]).toEqual(["?state:published"]);
    expect(overlay.nodes).toEqual([]);
    expect(overlay.edges).toMatchObject([
      { source: "?state:published", target: "draft", transitionDeleted: false },
    ]);
  });

  it("adds a node for a deleted state that nothing targets", () => {
    const after = BASE.replace(/ <state state_id="published"[\s\S]*?<\/state>\n/, "").replace(
      'new_state="published"',
      'new_state=""',
    );
    const overlay = graphOverlay(side(after).view, diff(BASE, after));
    expect(overlay.nodes).toMatchObject([{ key: "published", kind: "state", name: "published" }]);
    expect(overlay.edges.map(({ source, target }) => [source, target])).toEqual([[overlay.nodes[0]!.id, "draft"]]);
  });

  it("adds nothing when the diff lags behind the view", () => {
    const after = edit(BASE, { type: "deleteState", key: "published" });
    expect(graphOverlay(side(BASE).view, diff(BASE, after))).toEqual({
      deletedGhosts: new Set(),
      nodes: [],
      edges: [],
    });
  });
});

const TOOL = `<?xml version="1.0"?>
<object name="portal_workflow" meta_type="Plone Workflow Tool">
 <object name="a_workflow" meta_type="Workflow"/>
 <object name="b_workflow" meta_type="Workflow"/>
 <bindings>
  <default>
   <bound-workflow workflow_id="a_workflow"/>
  </default>
  <type type_id="File"/>
  <type type_id="Folder">
   <bound-workflow workflow_id="a_workflow"/>
  </type>
  <type type_id="News">
   <bound-workflow workflow_id="b_workflow"/>
  </type>
 </bindings>
</object>
`;

describe("workflows.xml", () => {
  const after = TOOL.replace(' <object name="b_workflow" meta_type="Workflow"/>\n', "")
    .replace(/  <type type_id="News">[\s\S]*?<\/type>\n/, "")
    .replace('<default>\n   <bound-workflow workflow_id="a_workflow"/>', '<default>\n   <bound-workflow workflow_id="c_workflow"/>')
    .replace('<type type_id="File"/>', '<type type_id="File"><bound-workflow workflow_id="a_workflow"/></type>\n  <type type_id="Event"/>');
  const result = diffWorkflowsTool(toolSide(TOOL), toolSide(after))!;

  it("compares the declarations, the types and the default chain", () => {
    expect(result.types).toMatchObject({
      File: { kind: "modified", before: { workflows: [] } },
      Event: { kind: "added" },
    });
    expect(result.deletedTypes.map(({ key }) => key)).toEqual(["News"]);
    expect(result.deletedDeclarations).toEqual(["b_workflow"]);
    expect(result.defaultChain).toMatchObject({ kind: "modified", before: { workflows: ["a_workflow"] } });
  });

  it("keeps the block of a disappeared workflow", () => {
    const groups = mergeWorkflowGroups(toolSide(after).view, result);
    expect(groups.workflows.find(({ workflowId }) => workflowId === "b_workflow")).toMatchObject({
      deleted: true,
      removed: [{ key: "News" }],
    });
    expect(groups.formerDefault).toBe("a_workflow");
  });

  it("marks everything as added without a committed version", () => {
    const added = diffWorkflowsTool(null, toolSide(TOOL))!;
    expect(Object.values(added.types).map(({ kind }) => kind)).toEqual(["added", "added", "added"]);
    expect(added.defaultChain?.kind).toBe("added");
  });
});
