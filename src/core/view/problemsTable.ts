// The table of the problems of a workflow: filters and grouping.

import type { ProblemView, Severity } from "../validate/rules";
import { fold } from "./text";
import type { EntityRef } from "./workflowView";

export type GroupBy = "none" | "severity" | "rule" | "element" | "permission";

/** What the table shows; kept by the webview. */
export interface ProblemsQuery {
  text: string;
  /** The hidden severities. */
  hidden: Severity[];
  /** `null`: all rules. */
  rule: string | null;
  groupBy: GroupBy;
  /** Keys of the collapsed groups, specific to the current grouping. */
  collapsed: string[];
}

export const DEFAULT_QUERY: ProblemsQuery = { text: "", hidden: [], rule: null, groupBy: "none", collapsed: [] };

export const GROUPINGS: readonly [GroupBy, string][] = [
  ["none", "None"],
  ["severity", "Severity"],
  ["rule", "Rule"],
  ["element", "Element"],
  ["permission", "Permission"],
];

/** From the most to the least severe. */
export const SEVERITY_ORDER: readonly Severity[] = ["error", "warning", "info"];

export const SEVERITY_LABELS: Record<Severity, string> = {
  error: "Error",
  warning: "Warning",
  info: "Information",
};

const ENTITY_LABELS = { state: "State", transition: "Transition" } as const;

export const elementLabel = (ref: EntityRef): string =>
  ref.kind === "workflow" ? "Workflow" : `${ENTITY_LABELS[ref.kind]} ${ref.key}`;

/** The search and the rule, without the severities. */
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

/** What each severity would show with the two other filters. */
export function severityCounts(problems: readonly ProblemView[], query: ProblemsQuery): Record<Severity, number> {
  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const { severity } of searched(problems, query)) {
    counts[severity]++;
  }
  return counts;
}

/** The rules to offer. The chosen rule stays, even without problems, so it can be removed. */
export const offeredRules = (problems: readonly ProblemView[], { rule }: ProblemsQuery): string[] =>
  [...new Set<string>([...problems.map(({ ruleId }) => ruleId), ...(rule === null ? [] : [rule])])].sort();

export interface ProblemGroup {
  key: string;
  label: string;
  /** In the order received, that of the XML. */
  problems: ProblemView[];
}

const NO_PERMISSION = "none";

const GROUP_OF: Record<Exclude<GroupBy, "none">, (problem: ProblemView) => Omit<ProblemGroup, "problems">> = {
  severity: ({ severity }) => ({ key: severity, label: SEVERITY_LABELS[severity] }),
  rule: ({ ruleId }) => ({ key: ruleId, label: ruleId }),
  element: ({ ref }) => ({ key: elementLabel(ref), label: elementLabel(ref) }),
  // Prefixed: even an empty name, `name=""`, differs from the absence of a permission.
  permission: ({ permission }) =>
    permission === undefined
      ? { key: NO_PERMISSION, label: "No permission" }
      : { key: `=${permission}`, label: permission || "(empty name)" },
};

/** By severity, most severe first; otherwise by first appearance, “No permission” at the end. */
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
  // The sort is stable: at equal rank, the order of appearance remains.
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}
