// Le tableau des anomalies d'un workflow : filtres et regroupement.

import type { ProblemView, Severity } from "../validate/rules";
import type { EntityRef } from "./workflowView";

export type GroupBy = "none" | "severity" | "rule" | "element" | "permission";

/** Ce que le tableau montre ; gardé par la webview. */
export interface ProblemsQuery {
  text: string;
  /** Les sévérités masquées. */
  hidden: Severity[];
  /** `null` : toutes les règles. */
  rule: string | null;
  groupBy: GroupBy;
  /** Clés des groupes repliés, propres au regroupement en cours. */
  collapsed: string[];
}

export const DEFAULT_QUERY: ProblemsQuery = { text: "", hidden: [], rule: null, groupBy: "none", collapsed: [] };

export const GROUPINGS: readonly [GroupBy, string][] = [
  ["none", "Aucun"],
  ["severity", "Sévérité"],
  ["rule", "Règle"],
  ["element", "Élément"],
  ["permission", "Permission"],
];

/** De la plus grave à la moins grave. */
export const SEVERITY_ORDER: readonly Severity[] = ["error", "warning", "info"];

export const SEVERITY_LABELS: Record<Severity, string> = {
  error: "Erreur",
  warning: "Avertissement",
  info: "Information",
};

const ENTITY_LABELS = { state: "État", transition: "Transition" } as const;

export const elementLabel = (ref: EntityRef): string =>
  ref.kind === "workflow" ? "Workflow" : `${ENTITY_LABELS[ref.kind]} ${ref.key}`;

/** Sans casse ni accents. */
const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** La recherche et la règle, sans les sévérités. */
function searched(problems: readonly ProblemView[], { text, rule }: ProblemsQuery): ProblemView[] {
  const wanted = fold(text.trim());
  return problems.filter(
    ({ ruleId, message, ref, permission }) =>
      (rule === null || ruleId === rule) &&
      (wanted === "" ||
        [message, ruleId, elementLabel(ref), permission ?? ""].some((field) => fold(field).includes(wanted))),
  );
}

export const filterProblems = (problems: readonly ProblemView[], query: ProblemsQuery): ProblemView[] =>
  searched(problems, query).filter(({ severity }) => !query.hidden.includes(severity));

/** Ce que chaque sévérité montrerait avec les deux autres filtres. */
export function severityCounts(problems: readonly ProblemView[], query: ProblemsQuery): Record<Severity, number> {
  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const { severity } of searched(problems, query)) {
    counts[severity]++;
  }
  return counts;
}

/** Les règles à proposer. La règle choisie reste, même sans anomalie, pour pouvoir la retirer. */
export const offeredRules = (problems: readonly ProblemView[], { rule }: ProblemsQuery): string[] =>
  [...new Set<string>([...problems.map(({ ruleId }) => ruleId), ...(rule === null ? [] : [rule])])].sort();

export interface ProblemGroup {
  key: string;
  label: string;
  /** Dans l'ordre reçu, celui du XML. */
  problems: ProblemView[];
}

const NO_PERMISSION = "none";

const GROUP_OF: Record<Exclude<GroupBy, "none">, (problem: ProblemView) => Omit<ProblemGroup, "problems">> = {
  severity: ({ severity }) => ({ key: severity, label: SEVERITY_LABELS[severity] }),
  rule: ({ ruleId }) => ({ key: ruleId, label: ruleId }),
  element: ({ ref }) => ({ key: elementLabel(ref), label: elementLabel(ref) }),
  // Préfixées : même un nom vide, `name=""`, se distingue de l'absence de permission.
  permission: ({ permission }) =>
    permission === undefined
      ? { key: NO_PERMISSION, label: "Sans permission" }
      : { key: `=${permission}`, label: permission || "(nom vide)" },
};

/** Par sévérité, la plus grave d'abord ; sinon par première apparition, « Sans permission » à la fin. */
export function groupProblems(problems: readonly ProblemView[], groupBy: Exclude<GroupBy, "none">): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>();
  for (const problem of problems) {
    const { key, label } = GROUP_OF[groupBy](problem);
    const group = groups.get(key);
    if (group) {
      group.problems.push(problem);
    } else {
      groups.set(key, { key, label, problems: [problem] });
    }
  }
  const rank = ({ key }: ProblemGroup) =>
    groupBy === "severity" ? SEVERITY_ORDER.indexOf(key as Severity) : Number(groupBy === "permission" && key === NO_PERMISSION);
  // Le tri est stable : à rang égal, l'ordre d'apparition reste.
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}
