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

/** Dans l'ordre d'un XML imaginaire : les sévérités et les permissions y sont mêlées. */
const PROBLEMS: ProblemView[] = [
  {
    ruleId: "missing-permission-map",
    severity: "warning",
    message: "« View » n'a de permission-map dans aucun des 2 états.",
    ref: { kind: "workflow" },
    permission: "View",
  },
  {
    ruleId: "isolated-state",
    severity: "warning",
    message: "L'état « gelé » est isolé.",
    ref: { kind: "state", key: "gelé" },
  },
  {
    ruleId: "undeclared-permission",
    severity: "error",
    message: "« Modify », mappée dans l'état « ouvert », n'est pas une permission déclarée.",
    ref: { kind: "state", key: "ouvert" },
    permission: "Modify",
  },
  {
    ruleId: "orphan-transition",
    severity: "info",
    message: "La transition « fermer » n'est proposée par aucun état.",
    ref: { kind: "transition", key: "fermer" },
  },
  {
    ruleId: "duplicate-role",
    severity: "warning",
    message: "Le rôle « Reader » est en double.",
    ref: { kind: "state", key: "ouvert" },
    permission: "View",
  },
];

const query = (changed: Partial<ProblemsQuery>): ProblemsQuery => ({ ...DEFAULT_QUERY, ...changed });
const rules = (problems: ProblemView[]) => problems.map(({ ruleId }) => ruleId);
const filtered = (changed: Partial<ProblemsQuery>) => rules(filterProblems(PROBLEMS, query(changed)));

describe("elementLabel", () => {
  it("nomme chaque sorte d'entité", () => {
    expect(elementLabel({ kind: "workflow" })).toBe("Workflow");
    expect(elementLabel({ kind: "state", key: "abandoned#2" })).toBe("État abandoned#2");
    expect(elementLabel({ kind: "transition", key: "propose" })).toBe("Transition propose");
  });
});

describe("filterProblems", () => {
  it("montre tout, dans l'ordre reçu, par défaut", () => {
    expect(filterProblems(PROBLEMS, DEFAULT_QUERY)).toEqual(PROBLEMS);
  });

  it("cherche sans tenir compte de la casse ni des accents", () => {
    expect(filtered({ text: "GELE" })).toEqual(["isolated-state"]);
    expect(filtered({ text: "  rôle " })).toEqual(["duplicate-role"]);
    expect(filtered({ text: "role" })).toEqual(["duplicate-role"]);
  });

  it("cherche dans la règle, l'élément et la permission", () => {
    expect(filtered({ text: "orphan-" })).toEqual(["orphan-transition"]);
    expect(filtered({ text: "transition fermer" })).toEqual(["orphan-transition"]);
    expect(filtered({ text: "modify" })).toEqual(["undeclared-permission"]);
    expect(filtered({ text: "workflow" })).toEqual(["missing-permission-map"]);
  });

  it("masque des sévérités et garde une seule règle", () => {
    expect(filtered({ hidden: ["warning"] })).toEqual(["undeclared-permission", "orphan-transition"]);
    expect(filtered({ rule: "isolated-state" })).toEqual(["isolated-state"]);
    expect(filtered({ hidden: ["error", "warning", "info"] })).toEqual([]);
  });

  it("cumule les filtres", () => {
    expect(filtered({ text: "ouvert", hidden: ["error"] })).toEqual(["duplicate-role"]);
    expect(filtered({ text: "ouvert", rule: "isolated-state" })).toEqual([]);
  });
});

describe("severityCounts", () => {
  it("compte avec la recherche et la règle, pas avec les sévérités masquées", () => {
    expect(severityCounts(PROBLEMS, query({ hidden: ["warning"] }))).toEqual({ error: 1, warning: 3, info: 1 });
    expect(severityCounts(PROBLEMS, query({ text: "ouvert" }))).toEqual({ error: 1, warning: 1, info: 0 });
    expect(severityCounts(PROBLEMS, query({ rule: "orphan-transition" }))).toEqual({ error: 0, warning: 0, info: 1 });
  });
});

describe("offeredRules", () => {
  it("propose les règles présentes, une fois chacune", () => {
    expect(offeredRules([...PROBLEMS, ...PROBLEMS], DEFAULT_QUERY)).toEqual([
      "duplicate-role",
      "isolated-state",
      "missing-permission-map",
      "orphan-transition",
      "undeclared-permission",
    ]);
  });

  it("garde la règle choisie quand elle n'a plus d'anomalie", () => {
    expect(offeredRules([], query({ rule: "duplicate-id" }))).toEqual(["duplicate-id"]);
  });
});

describe("groupProblems", () => {
  const summary = (groupBy: Parameters<typeof groupProblems>[1], problems = PROBLEMS) =>
    groupProblems(problems, groupBy).map(({ label, problems }) => [label, rules(problems)]);

  it("par sévérité, de la plus grave à la moins grave", () => {
    expect(summary("severity")).toEqual([
      ["Erreur", ["undeclared-permission"]],
      ["Avertissement", ["missing-permission-map", "isolated-state", "duplicate-role"]],
      ["Information", ["orphan-transition"]],
    ]);
  });

  it("par règle, dans l'ordre d'apparition", () => {
    expect(summary("rule").map(([label]) => label)).toEqual(rules(PROBLEMS));
  });

  it("par élément, en gardant l'ordre dans chaque groupe", () => {
    expect(summary("element")).toEqual([
      ["Workflow", ["missing-permission-map"]],
      ["État gelé", ["isolated-state"]],
      ["État ouvert", ["undeclared-permission", "duplicate-role"]],
      ["Transition fermer", ["orphan-transition"]],
    ]);
  });

  it("par permission, avec « Sans permission » à la fin", () => {
    expect(summary("permission")).toEqual([
      ["View", ["missing-permission-map", "duplicate-role"]],
      ["Modify", ["undeclared-permission"]],
      ["Sans permission", ["isolated-state", "orphan-transition"]],
    ]);
  });

  it("distingue un nom de permission vide de l'absence de permission", () => {
    const unnamed: ProblemView = { ...PROBLEMS[2]!, permission: "" };
    const groups = groupProblems([PROBLEMS[1]!, unnamed], "permission");
    expect(groups.map(({ label }) => label)).toEqual(["(nom vide)", "Sans permission"]);
    expect(new Set(groups.map(({ key }) => key)).size).toBe(2);
  });

  it("ne fait aucun groupe sans anomalie", () => {
    expect(groupProblems([], "severity")).toEqual([]);
  });
});

describe("sur article127_workflow", () => {
  const document = load("real/article127_workflow/definition.xml");
  const problems = problemViews(validate(document, buildWorkflow(document)));

  it.each(["severity", "rule", "element", "permission"] as const)(
    "range chaque anomalie dans un seul groupe, par %s",
    (groupBy) => {
      const groups = groupProblems(problems, groupBy);
      expect(groups.flatMap((group) => group.problems)).toHaveLength(problems.length);
      expect(new Set(groups.map(({ key }) => key)).size).toBe(groups.length);
    },
  );

  // En fenêtre étroite, la colonne Permission est masquée.
  it.each(fixtureFiles.filter((path) => !path.endsWith("workflows.xml")))(
    "nomme dans le message la permission de chaque anomalie (%s)",
    (path) => {
      const other = load(path);
      for (const { permission, message } of validate(other, buildWorkflow(other))) {
        if (permission !== undefined) {
          expect(message).toContain(`« ${permission} »`);
        }
      }
    },
  );

  it("retrouve la permission mal orthographiée de l'état abandoned", () => {
    const found = filterProblems(problems, query({ text: "codt_codt", rule: "undeclared-permission" }));
    expect(found.map(({ ref }) => elementLabel(ref))).toEqual(["État abandoned"]);
  });
});
