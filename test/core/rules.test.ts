import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEdits } from "../../src/core/edit/primitives";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import {
  closestPermission,
  type Problem,
  problemViews,
  type RuleId,
  RULES,
  type RuleSettings,
  validate,
} from "../../src/core/validate/rules";
import { parseXml, type XmlDocument } from "../../src/core/xml/tree";
import { fixtureFiles, fixtureVariants, lineNumber, load, readFixture, withLines } from "./helpers";

const ARTICLE127 = "real/article127_workflow/definition.xml";
const definitions = fixtureFiles.filter((path) => !path.endsWith("workflows.xml"));

const check = (document: XmlDocument, settings?: RuleSettings) => validate(document, buildWorkflow(document), settings);
const checkText = (text: string, settings?: RuleSettings) => check(parseXml(text), settings);
const real = (name: string) => check(load(`real/${name}/definition.xml`));

/** Rule, line, underlined text and entity. */
const summary = (document: XmlDocument, problems: Problem[]) =>
  problems.map(({ ruleId, range, ref, edgeKey }) => [
    ruleId,
    lineNumber(document.text, range.start),
    document.text.slice(range.start, range.end),
    "key" in ref ? `${ref.kind}:${ref.key}` : ref.kind,
    ...(edgeKey === undefined ? [] : [edgeKey]),
  ]);

const counts = (problems: Problem[]) => {
  const found: Partial<Record<RuleId, number>> = {};
  for (const { ruleId } of problems) {
    found[ruleId] = (found[ruleId] ?? 0) + 1;
  }
  return found;
};

interface Sample {
  initial?: string;
  permissions?: string[];
  states?: string;
  transitions?: string;
}

/** Small workflow, by default with two linked states and no problem. */
const sample = ({
  initial = "a",
  permissions = [],
  states = '<state state_id="a"><exit-transition transition_id="go"/></state>\n <state state_id="b"/>',
  transitions = '<transition transition_id="go" new_state="b"/>',
}: Sample = {}) =>
  `<dc-workflow workflow_id="w" initial_state="${initial}">
 ${permissions.map((name) => `<permission>${name}</permission>`).join("\n ")}
 ${states}
 ${transitions}
</dc-workflow>
`;

describe("real files", () => {
  it("article127: the five problems of the spec, invalidate_completion and the missing map", () => {
    const document = load(ARTICLE127);
    expect(summary(document, check(document))).toEqual([
      ["missing-permission-map", 27, "abandoned", "state:abandoned"],
      ["duplicate-role", 81, "<permission-role>Reader</permission-role>", "state:abandoned"],
      ["undeclared-permission", 149, "urban: Add CODT_CODT_Inquiry", "state:abandoned"],
      ["unknown-transition", 316, "invalidate_completion", "state:complete", "complete>invalidate_completion"],
      ["unknown-transition", 1197, "validate_report_2", "state:report_written", "report_written>validate_report_2"],
      ["isolated-state", 1345, "frozen_suspension", "state:frozen_suspension"],
      ["orphan-transition", 1946, "propose_complete", "transition:propose_complete"],
    ]);
  });

  it("codt: “Manage portal”, never mapped, only gives one warning", () => {
    const problems = real("codt_uniquelicence_workflow");
    expect(counts(problems)).toEqual({
      "missing-permission-map": 8,
      "undeclared-permission": 1,
      "isolated-state": 1,
      "orphan-transition": 1,
    });
    expect(problems[0]).toMatchObject({
      ref: { kind: "workflow" },
      message: "“Manage portal” has no permission-map in any of the 18 states.",
    });
    // The seven others are only missing in the “obsolete” state.
    expect(problems.filter(({ ref }) => ref.kind === "state" && ref.key === "obsolete")).toHaveLength(8);
  });

  it("envclassone: broken references and duplicate id", () => {
    const document = load("real/envclassone_workflow/definition.xml");
    expect(summary(document, check(document))).toEqual([
      ["missing-permission-map", 10, "<permission>Manage portal</permission>", "workflow"],
      ["unknown-transition", 1857, "complete", "state:inacceptable", "inacceptable>complete"],
      ["duplicate-id", 2501, "abandoned", "state:abandoned#2"],
      ["unknown-state", 2785, "pre_analysis", "transition:validate_temporary_address"],
    ]);
  });

  it("ticket: thirteen maps on undeclared permissions, without risky fixes", () => {
    const problems = real("ticket_workflow");
    expect(counts(problems)).toEqual({
      "undeclared-permission": 13,
      "missing-permission-map": 1,
      "isolated-state": 1,
    });
    expect(problems.filter(({ fix }) => fix)).toEqual([]);
  });

  it("only writes fixes for the two easy problems of article127", () => {
    const fixes = definitions.flatMap((path) => check(load(path)).flatMap(({ fix }) => fix?.title ?? []));
    expect(fixes).toEqual([
      "Remove the duplicate role “Reader”",
      "Replace with “urban: Add CODT_Inquiry”",
    ]);
  });
});

describe("rules", () => {
  it("reports nothing on a healthy workflow", () => {
    expect(checkText(sample())).toEqual([]);
  });

  it.each([
    ["absent", '<dc-workflow workflow_id="w"><state state_id="a"/></dc-workflow>', "<dc-workflow workflow_id=\"w\">"],
    ["empty", sample({ initial: "" }), 'initial_state=""'],
    ["unknown", sample({ initial: "z" }), "z"],
  ])("unknown-state: initial_state %s", (_, text, underlined) => {
    const [problem, ...others] = checkText(text);
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ ruleId: "unknown-state", severity: "error", ref: { kind: "workflow" } });
    expect(text.slice(problem!.range.start, problem!.range.end)).toBe(underlined);
  });

  it("unknown-state: an empty or missing new_state is valid", () => {
    const states = '<state state_id="a"><exit-transition transition_id="go"/><exit-transition transition_id="stay"/>' +
      '<exit-transition transition_id="loop"/></state>\n <state state_id="b"/>';
    const transitions =
      '<transition transition_id="go" new_state="b"/><transition transition_id="stay" new_state=""/>' +
      '<transition transition_id="loop"/>';
    expect(checkText(sample({ states, transitions }))).toEqual([]);
  });

  it("isolated-state: ignored when there is only one state", () => {
    expect(checkText(sample({ states: '<state state_id="a"/>', transitions: "" }))).toEqual([]);
  });

  it("isolated-state: a loop is an exit, an orphan transition is not an entry", () => {
    const states =
      '<state state_id="a"><exit-transition transition_id="loop"/></state>\n <state state_id="b"/>';
    const transitions = '<transition transition_id="loop"/>\n <transition transition_id="never" new_state="b"/>';
    expect(checkText(sample({ states, transitions })).map(({ ruleId, ref }) => [ruleId, ref])).toEqual([
      ["isolated-state", { kind: "state", key: "b" }],
      ["orphan-transition", { kind: "transition", key: "never" }],
    ]);
  });

  it("a namesake is only reported by duplicate-id", () => {
    const states =
      '<state state_id="a"><exit-transition transition_id="go"/></state>\n <state state_id="b"/>\n <state state_id="b"/>';
    const transitions =
      '<transition transition_id="go" new_state="b"/>\n <transition transition_id="go" new_state="a"/>\n ' +
      '<transition transition_id="x"/>\n <transition transition_id="x"/>';
    expect(checkText(sample({ states, transitions })).map(({ ruleId, ref }) => [ruleId, ref])).toEqual([
      ["duplicate-id", { kind: "state", key: "b#2" }],
      ["duplicate-id", { kind: "transition", key: "go#2" }],
      ["orphan-transition", { kind: "transition", key: "x" }],
      ["duplicate-id", { kind: "transition", key: "x#2" }],
    ]);
  });

  it("missing-permission-map: grouped if never mapped, otherwise per state", () => {
    const map = '<permission-map name="A" acquired="True"/>';
    const states =
      `<state state_id="a">${map}<exit-transition transition_id="go"/></state>\n <state state_id="b"/>`;
    const text = sample({ states, permissions: ["A", "B", "B"] });
    expect(checkText(text).map(({ message, ref }) => [message, ref])).toEqual([
      ["“B” has no permission-map in any of the 2 states.", { kind: "workflow" }],
      ["State “b” has no permission-map for “A”.", { kind: "state", key: "b" }],
    ]);
  });

  it("duplicate-role: each repetition is underlined and fixable", () => {
    const role = "<permission-role>R</permission-role>";
    const states = `<state state_id="a"><permission-map name="A">${role}${role}${role}</permission-map></state>`;
    const text = sample({ states, permissions: ["A"], transitions: "" });
    const problems = checkText(text);
    expect(problems.map(({ ruleId }) => ruleId)).toEqual(["duplicate-role", "duplicate-role"]);
    const fixed = applyEdits(text, problems.flatMap(({ fix }) => fix!.edits));
    expect(fixed).toBe(text.replace(role + role + role, role));
  });

  /** A single state whose maps of “A” are the given ones, one per line. */
  const mapped = (...maps: string[]) =>
    sample({ states: `<state state_id="a">\n  ${maps.join("\n  ")}\n </state>`, permissions: ["A"], transitions: "" });
  const map = (acquired: string, ...roles: string[]) =>
    `<permission-map name="A" acquired="${acquired}">${roles
      .map((role) => `<permission-role>${role}</permission-role>`)
      .join("")}</permission-map>`;

  it("duplicate-permission-map: reports the second map on its name, with its cell", () => {
    const text = mapped(map("False", "R"), map("True"));
    const [problem, ...others] = checkText(text);
    expect(others).toEqual([]);
    expect(problem).toMatchObject({
      ruleId: "duplicate-permission-map",
      severity: "error",
      ref: { kind: "state", key: "a" },
      permission: "A",
      message:
        "State “a” has another permission-map for “A”, different from the first one: only the first one is displayed.",
    });
    expect(problem!.range.start).toBeGreaterThan(text.indexOf('acquired="False"'));
    expect(text.slice(problem!.range.start, problem!.range.end)).toBe("A");
    // Which map to keep is a choice: no fix.
    expect(problem!.fix).toBeUndefined();
  });

  it("duplicate-permission-map: removes a map repeating the first one, up to role order", () => {
    const repeated = map("False", "S", "R");
    const text = mapped(map("False", "R", "S"), repeated);
    const [problem, ...others] = checkText(text);
    expect(others).toEqual([]);
    expect(problem!.message).toBe(
      "State “a” has another permission-map for “A”, identical to the first one: only the first one is displayed.",
    );
    expect(problem!.fix!.title).toBe("Remove the duplicate permission-map of “A”");
    expect(applyEdits(text, problem!.fix!.edits)).toBe(text.replace(`  ${repeated}\n`, ""));
  });

  it.each([
    ["a comment", '<permission-map name="A" acquired="True"><!-- à garder --></permission-map>'],
    ["an unmanaged element", '<permission-map name="A" acquired="True"><autre/></permission-map>'],
  ])("duplicate-permission-map: no fix if the map contains %s", (_, second) => {
    const [problem, ...others] = checkText(mapped(map("True"), second));
    expect(others).toEqual([]);
    expect(problem!.ruleId).toBe("duplicate-permission-map");
    expect(problem!.fix).toBeUndefined();
  });

  it("duplicate-permission-map: each map after the first, compared with it", () => {
    const problems = checkText(mapped(map("True"), map("False"), map("True")));
    expect(problems.map(({ ruleId, fix }) => [ruleId, fix !== undefined])).toEqual([
      ["duplicate-permission-map", false],
      ["duplicate-permission-map", true],
    ]);
  });

  it("duplicate-permission-map: the same permission in two states is not a duplicate", () => {
    const states = `<state state_id="a">${map("True")}<exit-transition transition_id="go"/></state>\n <state state_id="b">${map("True")}</state>`;
    expect(checkText(sample({ states, permissions: ["A"] }))).toEqual([]);
  });
});

describe("permission suggestion", () => {
  it("only keeps a close and unique neighbor", () => {
    expect(closestPermission("urban: Add CODT_CODT_Inquiry", ["urban: Add CODT_Inquiry", "urban: Add Contact"])).toBe(
      "urban: Add CODT_Inquiry",
    );
    expect(closestPermission("urban: Add CODT_Inquiry", ["urban: Add Contact"])).toBeUndefined();
    expect(closestPermission("liege.urban: Road Editor", ["liege.urban: Internal Editor"])).toBeUndefined();
    expect(closestPermission("Modify content", ["Modify contents", "Modify Content"])).toBeUndefined();
    // 20% of 5 characters: a single difference.
    expect(closestPermission("Viewx", ["View"])).toBe("View");
    expect(closestPermission("Veiw", ["View"])).toBeUndefined();
  });

  it("does not offer a fix that would create two maps", () => {
    const states =
      '<state state_id="a"><permission-map name="Modify content"/><permission-map name="Modify contnt"/></state>';
    const [problem, ...others] = checkText(sample({ states, permissions: ["Modify content"], transitions: "" }));
    expect(others).toEqual([]);
    expect(problem!.message).toMatch(/Close to “Modify content”, already mapped in this state\.$/);
    expect(problem!.fix).toBeUndefined();
  });
});

describe("article127 quick fixes", () => {
  const document = load(ARTICLE127);
  const fixed = (ruleId: RuleId) => applyEdits(document.text, check(document).find((p) => p.ruleId === ruleId)!.fix!.edits);

  it("removes only the line of the duplicate role", () => {
    const after = fixed("duplicate-role");
    expect(after).toBe(withLines(document.text, 81, 1));
    expect(counts(checkText(after))["duplicate-role"]).toBeUndefined();
  });

  it("only replaces the permission name, and the missing map disappears with it", () => {
    const after = fixed("undeclared-permission");
    const line = document.text.split("\n")[148]!;
    expect(after).toBe(withLines(document.text, 149, 1, line.replace("CODT_CODT_", "CODT_")));
    const remaining = counts(checkText(after));
    expect(remaining["undeclared-permission"]).toBeUndefined();
    expect(remaining["missing-permission-map"]).toBeUndefined();
  });
});

describe("settings", () => {
  const document = load(ARTICLE127);

  it("disables a rule or changes its severity", () => {
    const problems = check(document, { "unknown-transition": "off", "orphan-transition": "info" });
    expect(counts(problems)["unknown-transition"]).toBeUndefined();
    expect(problems.find(({ ruleId }) => ruleId === "orphan-transition")!.severity).toBe("info");
    expect(problems).toHaveLength(5);
  });

  it("ignores an unknown value or rule", () => {
    expect(check(document, { "orphan-transition": "fatal", "isolated-state": 0, inconnue: "off" })).toEqual(
      check(document),
    );
  });

  it("package.json describes the same rules and the same default severities", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    const setting = manifest.contributes.configuration.properties["ploneWorkflow.validation.rules"];
    const described = Object.entries(setting.properties as Record<string, { enum: string[]; default: string }>);
    expect(Object.fromEntries(described.map(([id, schema]) => [id, schema.default]))).toEqual(RULES);
    for (const [, schema] of described) {
      expect(schema.enum).toEqual(["error", "warning", "info", "off"]);
    }
  });

  it("sends neither offsets nor edits to the webview", () => {
    for (const view of problemViews(check(document))) {
      expect(Object.keys(view).sort()).toEqual(["edgeKey", "message", "permission", "ref", "ruleId", "severity"]);
    }
  });

  it("names the permission of problems targeting a matrix cell or row", () => {
    const found = problemViews(check(document)).flatMap(({ ruleId, permission }) =>
      permission === undefined ? [] : [[ruleId, permission]],
    );
    expect(found).toEqual([
      ["missing-permission-map", "urban: Add CODT_Inquiry"],
      ["duplicate-role", "View"],
      ["undeclared-permission", "urban: Add CODT_CODT_Inquiry"],
    ]);
    // A permission mapped nowhere: the problem targets the workflow and names the row.
    expect(real("codt_uniquelicence_workflow")[0]).toMatchObject({
      ref: { kind: "workflow" },
      permission: "Manage portal",
    });
  });
});

describe.each(fixtureVariants.filter(([name]) => !name.includes("workflows.xml")))("sweep of %s", (name, read) => {
  const document = parseXml(read());
  const problems = check(document);

  it("finds the same problems as in the original file", () => {
    const original = check(parseXml(readFixture(name.replace(/ \(.*\)$/, ""))));
    expect(problemViews(problems)).toEqual(problemViews(original));
  });

  it("applies each fix without breaking anything", () => {
    for (const { fix, ruleId, message } of problems) {
      if (fix) {
        const after = checkText(applyEdits(document.text, fix.edits));
        expect(after.some((p) => p.ruleId === ruleId && p.message === message)).toBe(false);
      }
    }
  });
});
