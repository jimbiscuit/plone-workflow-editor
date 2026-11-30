// Sans cela, un renommage s'afficherait comme une suppression et un ajout, avec
// toutes les flèches de l'élément. N'est retenu qu'un renommage sans équivoque : tout
// est identique sauf l'identifiant.

import { type DiffSide, diffState, diffTransition, entries, type StateEntry, type TransitionEntry } from "./workflowDiff";

/** Clés au commit → clés courantes. Un élément renommé a pour clé son identifiant. */
export interface Renames {
  states: Map<string, string>;
  transitions: Map<string, string>;
}

/** Les éléments dont l'identifiant, sans homonyme, n'existe que de ce côté. */
function alone<T extends { view: { id: string } }>(side: Map<string, T>, other: Map<string, T>): T[] {
  const counts = new Map<string, number>();
  for (const { view } of side.values()) {
    counts.set(view.id, (counts.get(view.id) ?? 0) + 1);
  }
  const taken = new Set([...other.values()].map(({ view }) => view.id));
  return [...side.values()].filter(({ view }) => counts.get(view.id) === 1 && !taken.has(view.id));
}

/** Ajoute à `renames` les paires qui n'ont qu'une correspondance possible. Vrai s'il y en a. */
function pair<T extends { view: { key: string } }>(
  renames: Map<string, string>,
  removed: readonly T[],
  created: readonly T[],
  same: (before: T, after: T) => boolean,
): boolean {
  const open = removed.filter(({ view }) => !renames.has(view.key));
  const used = new Set(renames.values());
  const free = created.filter(({ view }) => !used.has(view.key));
  const matches = open.map((before) => free.filter((after) => same(before, after)));
  let found = false;
  open.forEach((before, index) => {
    const [after, ...others] = matches[index]!;
    if (after && others.length === 0 && matches.filter((list) => list.includes(after)).length === 1) {
      renames.set(before.view.key, after.view.key);
      found = true;
    }
  });
  return found;
}

export function findRenames(base: DiffSide, current: DiffSide): Renames {
  const renames: Renames = { states: new Map(), transitions: new Map() };
  const oldStates = entries(base.view.states, base.workflow.states);
  const newStates = entries(current.view.states, current.workflow.states);
  const oldTransitions = entries(base.view.transitions, base.workflow.transitions);
  const newTransitions = entries(current.view.transitions, current.workflow.transitions);

  const exitsOf = (view: DiffSide["view"], key: string, renamed: ReadonlyMap<string, string>) =>
    JSON.stringify(
      view.edges
        .filter(({ source }) => source === key)
        .map(({ transitionId }) => renamed.get(transitionId) ?? transitionId)
        .sort(),
    );

  const sameState = (before: StateEntry, after: StateEntry): boolean => {
    const { diff, cells } = diffState(base, before, current, after);
    return (
      Object.keys(diff.fields).length === 0 &&
      diff.raw.added.length === 0 &&
      diff.raw.removed.length === 0 &&
      cells.length === 0 &&
      exitsOf(base.view, before.view.key, renames.transitions) ===
        exitsOf(current.view, after.view.key, new Map())
    );
  };

  const sameTransition = (before: TransitionEntry, after: TransitionEntry): boolean => {
    const diff = diffTransition(base, before, current, after, renames.states);
    return (
      Object.keys(diff.fields).length === 0 &&
      Object.keys(diff.lists).length === 0 &&
      [diff.raw, diff.guardRaw].every((raw) => raw.added.length === 0 && raw.removed.length === 0)
    );
  };

  // Un renommage peut en révéler un autre : un état et la transition qui le vise.
  let found = true;
  while (found) {
    const states = pair(
      renames.states,
      alone(oldStates, newStates),
      alone(newStates, oldStates),
      sameState,
    );
    const transitions = pair(
      renames.transitions,
      alone(oldTransitions, newTransitions),
      alone(newTransitions, oldTransitions),
      sameTransition,
    );
    found = states || transitions;
  }
  return renames;
}
