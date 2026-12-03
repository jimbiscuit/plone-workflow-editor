import { describe, expect, it } from "vitest";
import manifest from "../../package.json";
import { DEFINITION_VIEW_TYPE, viewTypeForPath, WORKFLOWS_VIEW_TYPE } from "../../src/core/viewType";

const definitions = [
  "/repo/profiles/default/workflows/article127_workflow/definition.xml",
  "C:\\repo\\profiles\\default\\workflows\\article127_workflow\\definition.xml",
  "/repo/Profiles/default/Workflows/demo/Definition.xml",
];

const bindings = [
  "/repo/profiles/default/workflows.xml",
  "C:\\repo\\profiles\\default\\workflows.xml",
];

const others = [
  "/repo/profiles/default/types/definition.xml",
  "/repo/profiles/default/workflows/definition.xml",
  "/repo/profiles/default/workflows/a/b/definition.xml",
  "/repo/profiles/default/workflows/demo/definition.xml.bak",
  "/repo/profiles/default/workflows/demo/other.xml",
  "/repo/profiles/default/my_workflows.xml",
  "/repo/profiles/default/workflowsXxml",
];

describe("viewTypeForPath", () => {
  it.each(definitions)("recognizes the definition.xml %s", (path) => {
    expect(viewTypeForPath(path)).toBe(DEFINITION_VIEW_TYPE);
  });

  it.each(bindings)("recognizes the workflows.xml %s", (path) => {
    expect(viewTypeForPath(path)).toBe(WORKFLOWS_VIEW_TYPE);
  });

  it.each(others)("ignores %s", (path) => {
    expect(viewTypeForPath(path)).toBeUndefined();
  });
});

describe("`when` clause of the title button", () => {
  const { when } = manifest.contributes.menus["editor/title"][0]!;
  const [, source, flags] = /resourcePath =~ \/(.*)\/([a-z]*)$/.exec(when)!;
  const pattern = new RegExp(source!, flags);

  it.each([...definitions, ...bindings])("shows the button for %s", (path) => {
    expect(pattern.test(path)).toBe(true);
  });

  it.each(others)("hides the button for %s", (path) => {
    expect(pattern.test(path)).toBe(false);
  });

  it("hides the button when a custom editor is active", () => {
    expect(when).toContain("!activeCustomEditorId");
  });

  it("declares the viewTypes used by the code", () => {
    expect(manifest.contributes.customEditors.map((editor) => editor.viewType)).toEqual([
      DEFINITION_VIEW_TYPE,
      WORKFLOWS_VIEW_TYPE,
    ]);
  });
});
