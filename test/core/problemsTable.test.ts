import { describe, expect, it } from "vitest";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { type ProblemView, problemViews, validate } from "../../src/core/validate/rules";
import {
  DEFAULT_QUERY,
  elementLabel,
  filterProblems,
  groupProblems,
  offeredRules,
  type ProblemsQuery,
  severityCounts,
} from "../../src/core/view/problemsTable";
import { fixtureFiles, load } from "./helpers";

/** In the order of an imaginary XML: severities and permissions are mixed in it. */
const PROBLEMS: ProblemView[] = [
  {
    ruleId: "missing-permission-map",
    severity: "warning",
    message: "“View” has no permission-map in any of the 2 states.",
    ref: { kind: "workflow" },
    permission: "View",
  },
  {
    ruleId: "isolated-state",
    severity: "warning",
    message: "State “gelé” is isolated.",
    ref: { kind: "state", key: "gelé" },
  },
  {
    ruleId: "undeclared-permission",
    severity: "error",
    message: "“Modify”, mapped in state “open”, is not a declared permission.",
    ref: { kind: "state", key: "open" },
    permission: "Modify",
  },
  {
    ruleId: "orphan-transition",
    severity: "info",
    message: "Transition “close” is not offered by any state.",
    ref: { kind: "transition", key: "close" },
  },
  {
    ruleId: "duplicate-role",
    severity: "warning",
    message: "Role “Reader” is duplicated.",
    ref: { kind: "state", key: "open" },
    permission: "View",
  },
];

const query = (changed: Partial<ProblemsQuery>): ProblemsQuery => ({ ...DEFAULT_QUERY, ...changed });
const rules = (problems: ProblemView[]) => problems.map(({ ruleId }) => ruleId);
const filtered = (changed: Partial<ProblemsQuery>) => rules(filterProblems(PROBLEMS, query(changed)));

describe("elementLabel", () => {
  it("names each kind of entity", () => {
    expect(elementLabel({ kind: "workflow" })).toBe("Workflow");
    expect(elementLabel({ kind: "state", key: "abandoned#2" })).toBe("State abandoned#2");
    expect(elementLabel({ kind: "transition", key: "propose" })).toBe("Transition propose");
  });
});

describe("filterProblems", () => {
  it("shows everything, in the order received, by default", () => {
    expect(filterProblems(PROBLEMS, DEFAULT_QUERY)).toEqual(PROBLEMS);
  });

  it("searches ignoring case and accents", () => {
    expect(filtered({ text: "GELE" })).toEqual(["isolated-state"]);
    expect(filtered({ text: "  rôle " })).toEqual(["duplicate-role"]);
    expect(filtered({ text: "role" })).toEqual(["duplicate-role"]);
  });

  it("searches the rule, the element and the permission", () => {
    expect(filtered({ text: "orphan-" })).toEqual(["orphan-transition"]);
    expect(filtered({ text: "transition close" })).toEqual(["orphan-transition"]);
    expect(filtered({ text: "modify" })).toEqual(["undeclared-permission"]);
    expect(filtered({ text: "workflow" })).toEqual(["missing-permission-map"]);
  });

  it("hides severities and keeps a single rule", () => {
    expect(filtered({ hidden: ["warning"] })).toEqual(["undeclared-permission", "orphan-transition"]);
    expect(filtered({ rule: "isolated-state" })).toEqual(["isolated-state"]);
    expect(filtered({ hidden: ["error", "warning", "info"] })).toEqual([]);
  });

  it("combines the filters", () => {
    expect(filtered({ text: "open", hidden: ["error"] })).toEqual(["duplicate-role"]);
    expect(filtered({ text: "open", rule: "isolated-state" })).toEqual([]);
  });
});

describe("severityCounts", () => {
  it("counts with the search and the rule, not with the hidden severities", () => {
    expect(severityCounts(PROBLEMS, query({ hidden: ["warning"] }))).toEqual({ error: 1, warning: 3, info: 1 });
    expect(severityCounts(PROBLEMS, query({ text: "open" }))).toEqual({ error: 1, warning: 1, info: 0 });
    expect(severityCounts(PROBLEMS, query({ rule: "orphan-transition" }))).toEqual({ error: 0, warning: 0, info: 1 });
  });
});

describe("offeredRules", () => {
  it("offers the present rules, each one once", () => {
    expect(offeredRules([...PROBLEMS, ...PROBLEMS], DEFAULT_QUERY)).toEqual([
      "duplicate-role",
      "isolated-state",
      "missing-permission-map",
      "orphan-transition",
      "undeclared-permission",
    ]);
  });

  it("keeps the chosen rule when it no longer has problems", () => {
    expect(offeredRules([], query({ rule: "duplicate-id" }))).toEqual(["duplicate-id"]);
  });
});

describe("groupProblems", () => {
  const summary = (groupBy: Parameters<typeof groupProblems>[1], problems = PROBLEMS) =>
    groupProblems(problems, groupBy).map(({ label, problems }) => [label, rules(problems)]);

  it("by severity, from the most to the least severe", () => {
    expect(summary("severity")).toEqual([
      ["Error", ["undeclared-permission"]],
      ["Warning", ["missing-permission-map", "isolated-state", "duplicate-role"]],
      ["Information", ["orphan-transition"]],
    ]);
  });

  it("by rule, in order of appearance", () => {
    expect(summary("rule").map(([label]) => label)).toEqual(rules(PROBLEMS));
  });

  it("by element, keeping the order within each group", () => {
    expect(summary("element")).toEqual([
      ["Workflow", ["missing-permission-map"]],
      ["State gelé", ["isolated-state"]],
      ["State open", ["undeclared-permission", "duplicate-role"]],
      ["Transition close", ["orphan-transition"]],
    ]);
  });

  it("by permission, with “No permission” at the end", () => {
    expect(summary("permission")).toEqual([
      ["View", ["missing-permission-map", "duplicate-role"]],
      ["Modify", ["undeclared-permission"]],
      ["No permission", ["isolated-state", "orphan-transition"]],
    ]);
  });

  it("tells an empty permission name apart from the absence of a permission", () => {
    const unnamed: ProblemView = { ...PROBLEMS[2]!, permission: "" };
    const groups = groupProblems([PROBLEMS[1]!, unnamed], "permission");
    expect(groups.map(({ label }) => label)).toEqual(["(empty name)", "No permission"]);
    expect(new Set(groups.map(({ key }) => key)).size).toBe(2);
  });

  it("makes no group without problems", () => {
    expect(groupProblems([], "severity")).toEqual([]);
  });
});

describe("on article127_workflow", () => {
  const document = load("real/article127_workflow/definition.xml");
  const problems = problemViews(validate(document, buildWorkflow(document)));

  it.each(["severity", "rule", "element", "permission"] as const)(
    "puts each problem in a single group, by %s",
    (groupBy) => {
      const groups = groupProblems(problems, groupBy);
      expect(groups.flatMap((group) => group.problems)).toHaveLength(problems.length);
      expect(new Set(groups.map(({ key }) => key)).size).toBe(groups.length);
    },
  );

  // In a narrow window, the Permission column is hidden.
  it.each(fixtureFiles.filter((path) => !path.endsWith("workflows.xml")))(
    "names the permission of each problem in the message (%s)",
    (path) => {
      const other = load(path);
      for (const { permission, message } of validate(other, buildWorkflow(other))) {
        if (permission !== undefined) {
          expect(message).toContain(`“${permission}”`);
        }
      }
    },
  );

  it("finds the misspelled permission of state abandoned", () => {
    const found = filterProblems(problems, query({ text: "codt_codt", rule: "undeclared-permission" }));
    expect(found.map(({ ref }) => elementLabel(ref))).toEqual(["State abandoned"]);
  });
});
