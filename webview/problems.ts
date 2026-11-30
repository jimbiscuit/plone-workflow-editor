import type { ProblemView, Severity } from "../src/core/validate/rules";
import type { CellRange } from "../src/core/view/permissions";
import type { EdgeView, EntityRef } from "../src/core/view/workflowView";

/** Résumé des anomalies d'un nœud, d'une flèche ou d'une entrée de liste. */
export interface Alert {
  /** La plus grave. */
  severity: Severity;
  messages: string[];
}

const RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };

export function alertOf(problems: readonly ProblemView[]): Alert | null {
  const [first, ...others] = problems;
  if (!first) {
    return null;
  }
  return {
    severity: others.reduce((worst, { severity }) => (RANK[severity] > RANK[worst] ? severity : worst), first.severity),
    messages: problems.map(({ message }) => message),
  };
}

export const sameRef = (a: EntityRef, b: EntityRef) =>
  a.kind === b.kind && (a.kind === "workflow" || ("key" in b && a.key === b.key));

export const problemsOf = (problems: readonly ProblemView[], ref: EntityRef): ProblemView[] =>
  problems.filter((problem) => sameRef(problem.ref, ref));

/** Les anomalies des cases, par `JSON.stringify([clé d'état, permission])`. */
export function problemsByCell(problems: readonly ProblemView[]): Map<string, ProblemView[]> {
  const found = new Map<string, ProblemView[]>();
  for (const problem of problems) {
    const { ref, permission } = problem;
    if (ref.kind === "state" && permission !== undefined) {
      const cell = JSON.stringify([ref.key, permission]);
      found.set(cell, [...(found.get(cell) ?? []), problem]);
    }
  }
  return found;
}

/** Les anomalies des cases sélectionnées, et des permissions de leurs lignes. */
export const problemsOfRange = (problems: readonly ProblemView[], range: CellRange): ProblemView[] =>
  problems.filter(
    ({ ref, permission }) =>
      permission !== undefined &&
      range.permissions.includes(permission) &&
      (ref.kind === "workflow" || (ref.kind === "state" && range.stateKeys.includes(ref.key))),
  );

/** Ce qui ne vise que cette flèche, et ce qui vise sa transition. */
export const problemsOfEdge = (problems: readonly ProblemView[], edge: EdgeView): ProblemView[] =>
  problems.filter(({ edgeKey, ref }) =>
    edgeKey === undefined ? ref.kind === "transition" && ref.key === edge.transitionKey : edgeKey === edge.key,
  );
