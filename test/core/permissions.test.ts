import { describe, expect, it } from "vitest";
import { impact, type Operation, planOperation } from "../../src/core/edit/operations";
import { hasRemovableMaps, permissionError, sameValue } from "../../src/core/edit/permissions";
import { applyEdits, removeElement } from "../../src/core/edit/primitives";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import {
  type CellValue,
  cellValue,
  copyCells,
  copyPermission,
  copyRole,
  copyState,
  knownRoles,
  matrixAxes,
  NO_FILTER,
  pasteActions,
  pasteOnRange,
  type PermissionClipboard,
  permissionRows,
  rangeBetween,
  stateRows,
  textFilter,
} from "../../src/core/view/permissions";
import { buildView, type WorkflowView } from "../../src/core/view/workflowView";
import { parseXml } from "../../src/core/xml/tree";
import { findAll, fixtureVariants, lineNumber, readFixture, withLines } from "./helpers";

const article = readFixture("real/article127_workflow/definition.xml");
const codt = readFixture("real/codt_uniquelicence_workflow/definition.xml");
const ticket = readFixture("real/ticket_workflow/definition.xml");

function plan(text: string, operation: Operation) {
  const document = parseXml(text);
  return planOperation(document, buildWorkflow(document), operation);
}

const run = (text: string, ...operations: Operation[]): string =>
  operations.reduce((current, operation) => applyEdits(current, plan(current, operation).edits), text);

const viewOf = (text: string): WorkflowView => {
  const document = parseXml(text);
  return buildView(document, buildWorkflow(document));
};

const stateOf = (view: WorkflowView, key: string) => view.states.find((state) => state.key === key)!;

const change = (stateKey: string, permission: string, patch: object): Operation => ({
  type: "changePermissionMaps",
  cells: [{ stateKey, permission }],
  ...patch,
});

const set = (...cells: CellValue[]): Operation => ({ type: "setPermissionMaps", cells });

const value = (acquired: boolean, ...roles: string[]) => ({ acquired, roles });

/** First line (starting at 1) containing `needle`, after the successive landmarks. */
function lineOf(text: string, ...needles: string[]): number {
  let at = 0;
  for (const needle of needles) {
    at = text.indexOf(needle, at);
    if (at === -1) {
      throw new Error(`“${needle}” not found`);
    }
  }
  return lineNumber(text, at);
}

/** The line of role `role` in the `permission` map of state `state`. */
const roleLine = (text: string, state: string, permission: string, role: string) =>
  lineOf(text, `state_id="${state}"`, `name="${permission}"`, `<permission-role>${role}<`);

const role = (name: string) => `   <permission-role>${name}</permission-role>`;

/** Known limitation (J3): a state written on one line is expanded at the first addition and does not close up again. */
const expanded = (text: string) =>
  text.replace(/^([ \t]*)(<state [^<>]*>)(<\/state>)(\r?\n)/gm, "$1$2$4$1$3$4");

/** The text without any permission-map: what a cell edit must not touch. */
function withoutMaps(text: string): string {
  const document = parseXml(text);
  return applyEdits(
    text,
    findAll(document.root, "permission-map").flatMap((map) => removeElement(document, map)),
  );
}

describe("roles and acquired of a cell", () => {
  it("inserts a role at its place in a sorted list", () => {
    const result = run(article, change("abandoned", "Delete objects", { addRoles: ["Editor"] }));
    const line = roleLine(article, "abandoned", "Delete objects", "Manager");
    expect(result).toBe(withLines(article, line, 0, role("Editor")));
  });

  it("appends at the end of an unsorted list", () => {
    // Contributor, Editor, Manager, AddressEditor.
    const result = run(article, change("abandoned", "Modify portal content", { addRoles: ["Reader"] }));
    const line = roleLine(article, "abandoned", "Modify portal content", "AddressEditor");
    expect(result).toBe(withLines(article, line + 1, 0, role("Reader")));
  });

  it("removes all occurrences of a role, without touching the duplicate of another", () => {
    const first = roleLine(article, "abandoned", "View", "Reader");
    expect(run(article, change("abandoned", "View", { removeRoles: ["Reader"] }))).toBe(
      withLines(article, first, 2),
    );
    const manager = roleLine(article, "abandoned", "View", "Manager");
    expect(run(article, change("abandoned", "View", { removeRoles: ["Manager"] }))).toBe(
      withLines(article, manager, 1),
    );
  });

  it("writes nothing without a change", () => {
    for (const operation of [
      change("abandoned", "View", { addRoles: ["Reader"] }),
      change("abandoned", "View", { removeRoles: ["Inconnu"] }),
      change("abandoned", "View", { acquired: false }),
      // Without a map, there is nothing to remove.
      change("abandoned", "urban: Add CODT_Inquiry", { removeRoles: ["Manager"] }),
    ]) {
      expect(plan(article, operation).edits).toEqual([]);
    }
  });

  it("only replaces the value of acquired", () => {
    const line = lineOf(article, 'state_id="abandoned"', 'name="View"');
    expect(run(article, change("abandoned", "View", { acquired: true }))).toBe(
      withLines(article, line, 1, '  <permission-map name="View" acquired="True">'),
    );
  });

  it("creates the missing map after that of the previous declared permission", () => {
    const result = run(article, change("abandoned", "urban: Add CODT_Inquiry", { addRoles: ["Manager"] }));
    // “urban: Add Contact” precedes “urban: Add CODT_Inquiry” in the <permission> elements.
    const next = lineOf(article, 'state_id="abandoned"', 'name="urban: Add Contact"', 'name="urban: Add Corporation"');
    expect(result).toBe(
      withLines(
        article,
        next,
        0,
        '  <permission-map name="urban: Add CODT_Inquiry" acquired="True">',
        role("Manager"),
        "  </permission-map>",
      ),
    );
  });

  it("writes an empty map on two lines, like the exports", () => {
    const result = run(article, change("abandoned", "urban: Add CODT_Inquiry", { acquired: false }));
    expect(result).toContain('  <permission-map name="urban: Add CODT_Inquiry" acquired="False">\n  </permission-map>\n');
  });

  it("modifies an undeclared map, but does not create one", () => {
    const wrong = "urban: Add CODT_CODT_Inquiry";
    expect(run(article, change("abandoned", wrong, { acquired: true }))).not.toBe(article);
    const refused = plan(article, change("complete", wrong, { addRoles: ["Manager"] }));
    expect(refused.edits).toEqual([]);
    expect(refused.notice).toBe(
      `No permission-map was created for undeclared permissions: ${wrong}.`,
    );
  });
});

describe("content of a cell", () => {
  it("removes the map with its lines", () => {
    const start = lineOf(article, 'state_id="abandoned"', 'name="Delete objects"');
    expect(run(article, set({ stateKey: "abandoned", permission: "Delete objects", value: null }))).toBe(
      withLines(article, start, 3),
    );
  });

  it("keeps common roles and does not copy duplicates", () => {
    const result = run(
      article,
      set({ stateKey: "abandoned", permission: "Delete objects", value: value(false, "Manager", "Editor", "Editor") }),
    );
    const line = roleLine(article, "abandoned", "Delete objects", "Manager");
    expect(result).toBe(withLines(article, line, 0, role("Editor")));
  });

  it("replaces all roles at the same place, in the requested order", () => {
    const line = roleLine(article, "abandoned", "Delete objects", "Manager");
    expect(
      run(article, set({ stateKey: "abandoned", permission: "Delete objects", value: value(false, "Reader", "Editor") })),
    ).toBe(withLines(article, line, 1, role("Reader"), role("Editor")));
  });

  const SMALL = `<dc-workflow workflow_id="w">
 <permission>A</permission>
 <permission>B</permission>
 <permission>C</permission>
 <state state_id="empty"/>
 <state state_id="s">
  <exit-transition transition_id="go"/>
  <permission-map name="B" acquired="False"/>
 </state>
</dc-workflow>
`;

  it("groups insertions in a self-closing state and map", () => {
    const result = run(
      SMALL,
      set(
        { stateKey: "empty", permission: "C", value: value(true) },
        { stateKey: "empty", permission: "A", value: value(false, "Manager") },
        { stateKey: "s", permission: "B", value: value(true, "Reader", "Editor") },
      ),
    );
    expect(result).toBe(`<dc-workflow workflow_id="w">
 <permission>A</permission>
 <permission>B</permission>
 <permission>C</permission>
 <state state_id="empty">
  <permission-map name="A" acquired="False">
   <permission-role>Manager</permission-role>
  </permission-map>
  <permission-map name="C" acquired="True">
  </permission-map>
 </state>
 <state state_id="s">
  <exit-transition transition_id="go"/>
  <permission-map name="B" acquired="True">
   <permission-role>Reader</permission-role>
   <permission-role>Editor</permission-role>
  </permission-map>
 </state>
</dc-workflow>
`);
  });

  it("inserts on both sides of an existing map", () => {
    const result = run(SMALL, set(
      { stateKey: "s", permission: "A", value: value(true) },
      { stateKey: "s", permission: "C", value: value(true) },
    ));
    expect(result).toContain(
      `  <permission-map name="A" acquired="True">
  </permission-map>
  <permission-map name="B" acquired="False"/>
  <permission-map name="C" acquired="True">
  </permission-map>
 </state>`,
    );
  });

  it("inserts in place of a removed map", () => {
    const result = run(SMALL, set(
      { stateKey: "s", permission: "B", value: null },
      { stateKey: "s", permission: "A", value: value(true) },
      { stateKey: "s", permission: "C", value: value(true) },
    ));
    expect(result).toContain(
      `  <exit-transition transition_id="go"/>
  <permission-map name="A" acquired="True">
  </permission-map>
  <permission-map name="C" acquired="True">
  </permission-map>
 </state>`,
    );
  });

  const commented = SMALL.replace(
    '<permission-map name="B" acquired="False"/>',
    `<permission-map name="B" acquired="False">
   <!-- choisi exprès -->
   <permission-role>Manager</permission-role>
  </permission-map>`,
  );

  it("keeps comments when changing roles, and refuses to remove the map", () => {
    const result = run(commented, set({ stateKey: "s", permission: "B", value: value(false, "Editor") }));
    expect(result).toContain("<!-- choisi exprès -->\n   <permission-role>Editor</permission-role>\n  </permission-map>");
    expect(() => plan(commented, set({ stateKey: "s", permission: "B", value: null }))).toThrow(/comment/);
  });

  it("refuses to modify a permission mapped twice in the state", () => {
    const twice = SMALL.replace(
      '<permission-map name="B" acquired="False"/>',
      '<permission-map name="B" acquired="False"/>\n  <permission-map name="B" acquired="True"/>',
    );
    expect(() => plan(twice, change("s", "B", { acquired: true }))).toThrow(/several permission-maps/);
    expect(plan(twice, change("s", "B", { acquired: false })).edits).toEqual([]);
  });

  it("refuses a disappeared state", () => {
    expect(() => plan(article, change("disparu", "View", { acquired: true }))).toThrow(/no longer exists/);
  });
});

describe("managed permissions", () => {
  it("adds only the declaration, after the last one", () => {
    const line = lineOf(article, "<permission>List folder contents<");
    expect(run(article, { type: "addPermission", name: " Nouvelle <& ", createMaps: false })).toBe(
      withLines(article, line + 1, 0, " <permission>Nouvelle &lt;&amp;</permission>"),
    );
  });

  it("refuses an empty or already declared name", () => {
    const workflow = buildWorkflow(parseXml(article));
    expect(permissionError(workflow, "  ")).toMatch(/Empty/);
    expect(permissionError(workflow, "View ")).toMatch(/already declared/);
    expect(() => plan(article, { type: "addPermission", name: "View", createMaps: true })).toThrow(/already/);
  });

  it("creates the missing maps and keeps the existing ones", () => {
    // The misspelled permission of article127 already has a map in “abandoned”.
    const name = "urban: Add CODT_CODT_Inquiry";
    const view = viewOf(run(article, { type: "addPermission", name, createMaps: true }));
    for (const state of view.states) {
      expect(cellValue(state, name)).toEqual(
        state.key === "abandoned" ? value(false, "Contributor", "Editor", "Manager") : value(true),
      );
    }
  });

  it("describes what the deletion touches", () => {
    const workflow = buildWorkflow(parseXml(ticket));
    const detail = impact(workflow, { type: "removePermission", name: "View", removeMaps: true })!;
    expect(detail).toMatch(/States that have a permission-map for it: /);
    expect(hasRemovableMaps(workflow, "View")).toBe(true);
    const guarded = `<dc-workflow workflow_id="w"><permission>P</permission>
 <transition transition_id="t"><guard><guard-permission>P</guard-permission></guard></transition></dc-workflow>`;
    const model = buildWorkflow(parseXml(guarded));
    expect(impact(model, { type: "removePermission", name: "P", removeMaps: true })).toBe(
      "No state has a permission-map for it.\nGuards referring to it, kept (transitions): t.",
    );
    expect(hasRemovableMaps(model, "P")).toBe(false);
  });

  it("keeps the maps when another declaration remains", () => {
    const twice = `<dc-workflow workflow_id="w">
 <permission>P</permission>
 <permission>P</permission>
 <state state_id="a">
  <permission-map name="P" acquired="True"/>
 </state>
</dc-workflow>
`;
    expect(run(twice, { type: "removePermission", name: "P", removeMaps: true })).toBe(withLines(twice, 3, 1));
  });
});

describe("copy-paste", () => {
  const view = viewOf(article);

  const only = (clipboard: PermissionClipboard, targets: string[], at = 0, target = view) =>
    pasteActions(target, clipboard, targets)[at]!;

  it("pastes a whole state: the target becomes identical, with its undeclared permissions", () => {
    const clipboard = copyState(view, "abandoned")!;
    const action = only(clipboard, ["complete"]);
    expect(action.label).toBe("Paste the permissions of “abandoned”");
    const result = plan(article, action.operation);
    // The misspelled permission is not propagated.
    expect(result.notice).toContain("urban: Add CODT_CODT_Inquiry");
    const after = viewOf(applyEdits(article, result.edits));
    for (const { permission } of permissionRows(view).filter(({ declared }) => declared)) {
      const wanted = cellValue(stateOf(view, "abandoned"), permission);
      expect(sameValue(cellValue(stateOf(after, "complete"), permission), wanted), permission).toBe(true);
    }
    expect(withoutMaps(applyEdits(article, result.edits))).toBe(withoutMaps(article));
  });

  it("removes the maps the copied state does not have", () => {
    // “abandoned” receives “complete”: its misspelled map disappears.
    const after = viewOf(run(article, only(copyState(view, "complete")!, ["abandoned"]).operation));
    const names = (from: WorkflowView, key: string) =>
      stateOf(from, key)
        .permissionMaps.map(({ name }) => name)
        .sort();
    expect(names(after, "abandoned")).toEqual(names(view, "complete"));
  });

  it("between two workflows, keeps the permissions the source does not manage", () => {
    const source = viewOf(ticket);
    const clipboard = copyState(source, source.states[0]!.key)!;
    const result = plan(article, only(clipboard, ["complete"]).operation);
    const after = viewOf(applyEdits(article, result.edits));
    const unhandled = view.permissions.filter((name) => !source.permissions.includes(name));
    expect(unhandled.length).toBeGreaterThan(0);
    for (const name of unhandled) {
      expect(cellValue(stateOf(after, "complete"), name)).toEqual(cellValue(stateOf(view, "complete"), name));
    }
    for (const name of view.permissions.filter((candidate) => source.permissions.includes(candidate))) {
      const wanted = cellValue(source.states[0]!, name);
      expect(sameValue(cellValue(stateOf(after, "complete"), name), wanted), name).toBe(true);
    }
    // The permissions only “ticket” manages are not created.
    expect(permissionRows(after)).toEqual(permissionRows(view));
  });

  it("pastes a permission onto several states", () => {
    const clipboard = copyPermission(view, "abandoned", "Delete objects")!;
    const action = only(clipboard, ["complete", "deposit"]);
    expect(action.label).toBe("Paste “Delete objects” from “abandoned” onto 2 states");
    const after = viewOf(run(article, action.operation));
    for (const key of ["complete", "deposit"]) {
      expect(cellValue(stateOf(after, key), "Delete objects")).toEqual(value(false, "Manager"));
    }
  });

  it("adds or removes a role where the source has it, without touching the rest", () => {
    const clipboard = copyRole(view, "abandoned", "AddressEditor")!;
    expect(clipboard).toMatchObject({ kind: "role", sourceId: "abandoned" });
    const permissions = (clipboard as Extract<PermissionClipboard, { kind: "role" }>).permissions;
    expect(permissions).toEqual([
      "Modify portal content",
      "liege.urban: Description Editor",
      "liege.urban: Habitation Editor",
      "imio.urban: Add Parcel",
    ]);
    const [add, remove] = pasteActions(view, clipboard, ["complete"]);
    expect([add!.label, remove!.label]).toEqual([
      "Add role “AddressEditor” as in “abandoned”",
      "Remove role “AddressEditor” as in “abandoned”",
    ]);
    const added = viewOf(run(article, add!.operation));
    for (const { permission } of permissionRows(view)) {
      const roles = cellValue(stateOf(added, "complete"), permission)?.roles ?? [];
      const before = cellValue(stateOf(view, "complete"), permission)?.roles ?? [];
      const expected = permissions.includes(permission) ? new Set([...before, "AddressEditor"]) : new Set(before);
      expect(new Set(roles), permission).toEqual(expected);
    }
    // Remove from abandoned what was copied into it.
    const removed = viewOf(run(article, only(clipboard, ["abandoned"], 1).operation));
    expect(copyRole(removed, "abandoned", "AddressEditor")).toBeNull();
  });

  it("writes nothing when the paste changes nothing", () => {
    for (const clipboard of [
      copyState(view, "complete")!,
      copyPermission(view, "complete", "View")!,
      copyPermission(view, "abandoned", "urban: Add CODT_Inquiry")!,
    ]) {
      const source = clipboard.kind === "permission" && clipboard.value === null ? "abandoned" : "complete";
      expect(plan(article, only(clipboard, [source]).operation).edits).toEqual([]);
    }
  });

  const range = { permissions: ["View", "Delete objects"], stateKeys: ["abandoned", "complete"] };

  it("copies a single cell as a permission, and pastes it onto N cells", () => {
    const one = copyCells(view, { permissions: ["View"], stateKeys: ["abandoned"] })!;
    expect(one).toEqual(copyPermission(view, "abandoned", "View"));
    const pasted = pasteOnRange(one, range);
    expect("operation" in pasted && pasted.operation).toMatchObject({
      cells: [
        { stateKey: "abandoned", permission: "View" },
        { stateKey: "abandoned", permission: "Delete objects" },
        { stateKey: "complete", permission: "View" },
        { stateKey: "complete", permission: "Delete objects" },
      ],
    });
  });

  it("pastes a range position by position, between ranges of the same size", () => {
    const copied = copyCells(view, range)!;
    const target = { permissions: ["Access contents information", "Add portal content"], stateKeys: ["deposit", "complete"] };
    const pasted = pasteOnRange(copied, target);
    if (!("operation" in pasted)) {
      throw new Error(pasted.error);
    }
    const after = viewOf(run(article, pasted.operation));
    range.permissions.forEach((permission, row) => {
      range.stateKeys.forEach((key, column) => {
        const found = cellValue(stateOf(after, target.stateKeys[column]!), target.permissions[row]!);
        expect(sameValue(found, cellValue(stateOf(view, key), permission))).toBe(true);
      });
    });
    expect(pasteOnRange(copied, { permissions: ["View"], stateKeys: ["deposit"] })).toEqual({
      error: "The copied range is 2 × 2 cells (rows × columns): select a range of the same size.",
    });
  });

  it("removes the map when pasting a cell that has none", () => {
    const missing = copyPermission(view, "abandoned", "urban: Add CODT_Inquiry")!;
    const pasted = pasteOnRange(missing, { permissions: ["Delete objects"], stateKeys: ["abandoned"] });
    const after = viewOf(run(article, (pasted as { operation: Operation }).operation));
    expect(cellValue(stateOf(after, "abandoned"), "Delete objects")).toBeNull();
  });

  it("refuses to paste a state or a role onto the matrix", () => {
    for (const clipboard of [copyState(view, "abandoned")!, copyRole(view, "abandoned", "Reader")!]) {
      expect(pasteOnRange(clipboard, range)).toHaveProperty("error");
    }
    expect(pasteActions(view, copyCells(view, range)!, ["deposit"])).toEqual([]);
    expect(pasteActions(view, null, ["deposit"])).toEqual([]);
  });

  it("gives the rectangle between two cells, whatever the direction", () => {
    const [first, second] = view.states.map(({ key }) => key);
    const a = { stateKey: second!, permission: "View" };
    const b = { stateKey: first!, permission: "Delete objects" };
    const expected = { permissions: ["Delete objects", "Modify portal content", "View"], stateKeys: [first, second] };
    const axes = matrixAxes(view, NO_FILTER);
    expect(rangeBetween(axes, a, b)).toEqual(expected);
    expect(rangeBetween(axes, b, a)).toEqual(expected);
    expect(rangeBetween(axes, a, { ...b, stateKey: "disparu" })).toBeNull();
  });

  it("only shows an undeclared permission for the state that maps it", () => {
    const wrong = { permission: "urban: Add CODT_CODT_Inquiry", declared: false };
    expect(stateRows(view, "abandoned")).toEqual(permissionRows(view));
    expect(stateRows(view, "abandoned").at(-1)).toEqual(wrong);
    // Declared permissions remain, even without a map.
    expect(stateRows(view, "complete")).toEqual(permissionRows(view).filter(({ declared }) => declared));
  });

  it("lists the rows and the known roles", () => {
    const rows = permissionRows(view);
    expect(rows).toHaveLength(25);
    expect(rows.at(-1)).toEqual({ permission: "urban: Add CODT_CODT_Inquiry", declared: false });
    expect(knownRoles(view)).toContain("AddressEditor");
    expect(knownRoles(view)).toEqual([...knownRoles(view)].sort());
  });

  it("copies the whole codt matrix, shifted by one state, in a reasonable time", () => {
    const source = viewOf(codt);
    const permissions = permissionRows(source).map(({ permission }) => permission);
    const keys = source.states.map(({ key }) => key);
    const copied = copyCells(source, { permissions, stateKeys: [...keys.slice(1), keys[0]!] })!;
    const pasted = pasteOnRange(copied, { permissions, stateKeys: keys });
    const operation = (pasted as { operation: Operation }).operation;
    const started = performance.now();
    const result = plan(codt, operation);
    expect(performance.now() - started).toBeLessThan(3000);
    const after = viewOf(applyEdits(codt, result.edits));
    const declared = permissionRows(source).filter((row) => row.declared);
    keys.forEach((key, at) => {
      for (const { permission } of declared) {
        const wanted = cellValue(source.states[(at + 1) % keys.length]!, permission);
        expect(sameValue(cellValue(stateOf(after, key), permission), wanted), `${key} ${permission}`).toBe(true);
      }
    });
  });
});

describe.each(fixtureVariants.filter(([name]) => !name.includes("workflows.xml")))("sweep of %s", (_, read) => {
  const text = read();
  const view = viewOf(text);
  const rows = permissionRows(view).map(({ permission }) => permission);

  it("writes nothing when each cell receives its own content, even in another order", () => {
    const cells = view.states.flatMap((state) =>
      rows.map((permission) => {
        const found = cellValue(state, permission);
        return {
          stateKey: state.key,
          permission,
          value: found && { acquired: found.acquired, roles: [...found.roles].reverse() },
        };
      }),
    );
    expect(plan(text, set(...cells)).edits).toEqual([]);
  });

  it("pastes a state onto all the others without touching anything outside the permission-maps", () => {
    const [source, ...targets] = view.states;
    if (!source || targets.length === 0) {
      return;
    }
    const [action] = pasteActions(view, copyState(view, source.key), targets.map(({ key }) => key));
    const result = applyEdits(text, plan(text, action!.operation).edits);
    const after = viewOf(result);
    const declared = new Set(view.permissions);
    for (const target of targets) {
      for (const permission of rows) {
        // An undeclared permission is not created where it was missing.
        if (declared.has(permission) || cellValue(target, permission)) {
          const wanted = cellValue(source, permission);
          expect(sameValue(cellValue(stateOf(after, target.key), permission), wanted), permission).toBe(true);
        }
      }
    }
    expect(withoutMaps(result)).toBe(expanded(withoutMaps(text)));
    if (!text.includes("\r\n")) {
      expect(result).not.toContain("\r");
    } else {
      expect(result.replace(/\r\n/g, "")).not.toContain("\n");
    }
  });

  it("gets the original file back after adding then removing a permission", () => {
    const added = run(text, { type: "addPermission", name: "zz: Nouvelle permission", createMaps: true });
    const removed = run(added, { type: "removePermission", name: "zz: Nouvelle permission", removeMaps: true });
    expect(removed).toBe(expanded(text));
  });
});

describe("matrix filter", () => {
  const view = viewOf(article);
  const all = matrixAxes(view, NO_FILTER);
  const stateKeys = view.states.map(({ key }) => key);

  it("textFilter: one term is enough, ignoring case and accents; without a term, everything matches", () => {
    for (const empty of ["", "  ", " , ,"]) {
      expect(textFilter(empty)).toBeNull();
    }
    const matches = textFilter(" Éditeur, view ,")!;
    expect(matches("urban Editeur")).toBe(true);
    expect(matches("View")).toBe(true);
    expect(matches("Delete objects")).toBe(false);
    // Several fields: the id or the title.
    expect(matches("a", "Aperçu (view)")).toBe(true);
  });

  it("without a filter, the axes are those of the whole matrix", () => {
    expect(all).toEqual({ rows: permissionRows(view), stateKeys });
  });

  it("filters permissions and states, each on its own side, in matrix order", () => {
    const axes = matrixAxes(view, { permissions: "delete, view", states: "" });
    expect(axes.stateKeys).toEqual(stateKeys);
    const names = axes.rows.map(({ permission }) => permission);
    expect(names).toEqual(all.rows.map(({ permission }) => permission).filter((name) => /delete|view/i.test(name)));
    expect(names).toContain("View");
    expect(matrixAxes(view, { permissions: "", states: "abandoned, deposit" })).toEqual({
      rows: all.rows,
      stateKeys: stateKeys.filter((key) => /abandoned|deposit/.test(key)),
    });
  });

  it("searches a state by its id or its title", () => {
    const titled = viewOf(
      '<dc-workflow workflow_id="w"><state state_id="a" title="Brouillon"/><state state_id="b" title="Publié"/></dc-workflow>',
    );
    expect(matrixAxes(titled, { permissions: "", states: "publie" }).stateKeys).toEqual(["b"]);
    expect(matrixAxes(titled, { permissions: "", states: "a" }).stateKeys).toEqual(["a"]);
  });

  it("a range contains no hidden cell, even between its two corners", () => {
    const [first, , third] = stateKeys;
    const axes = { rows: [all.rows[0]!, all.rows[5]!], stateKeys: [first!, third!] };
    const range = rangeBetween(
      axes,
      { stateKey: first!, permission: all.rows[0]!.permission },
      { stateKey: third!, permission: all.rows[5]!.permission },
    );
    expect(range).toEqual({
      permissions: [all.rows[0]!.permission, all.rows[5]!.permission],
      stateKeys: [first, third],
    });
  });

  it("a hidden corner: no more range", () => {
    const axes = matrixAxes(view, { permissions: "view", states: "" });
    const shown = { stateKey: stateKeys[0]!, permission: "View" };
    expect(rangeBetween(axes, shown, shown)).not.toBeNull();
    expect(rangeBetween(axes, shown, { ...shown, permission: "Delete objects" })).toBeNull();
  });

  it("pasting onto a filtered range only modifies the visible cells", () => {
    const axes = matrixAxes(view, { permissions: "delete objects, view", states: "deposit, abandoned" });
    expect(axes.rows.map(({ permission }) => permission)).toEqual(["Delete objects", "View"]);
    expect(axes.stateKeys).toHaveLength(2);
    const range = rangeBetween(
      axes,
      { stateKey: axes.stateKeys[0]!, permission: "Delete objects" },
      { stateKey: axes.stateKeys[1]!, permission: "View" },
    )!;
    const source = { kind: "permission", sourceId: "s", permission: "View", value: { acquired: false, roles: ["Neuf"] } };
    const pasted = pasteOnRange(source as PermissionClipboard, range) as { operation: Operation };
    const after = viewOf(run(article, pasted.operation));
    const changed = after.states.flatMap((state) =>
      all.rows
        .map(({ permission }) => permission)
        .filter(
          (permission) =>
            !sameValue(cellValue(state, permission), cellValue(stateOf(view, state.key), permission)),
        )
        .map((permission) => `${state.key} ${permission}`),
    );
    expect(changed.sort()).toEqual(
      axes.stateKeys.flatMap((key) => [`${key} Delete objects`, `${key} View`]).sort(),
    );
  });
});
