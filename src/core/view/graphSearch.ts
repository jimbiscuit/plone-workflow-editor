// Graph search: the states and transitions matching a text, and the nodes to
// frame in order to show them. Pure: the webview uses it.

import type { TranslationsView } from "../i18n/translations";
import { fold } from "./text";
import type { EntityRef, WorkflowView } from "./workflowView";

export interface GraphMatch {
  ref: Exclude<EntityRef, { kind: "workflow" }>;
  id: string;
  title: string;
  /** The translation in the displayed language, if found. */
  translation?: string;
}

/**
 * The states then the transitions whose id, title or translation contains `text`,
 * ignoring case and accents. First the ids starting with it, then those
 * containing it, then the others.
 */
export function searchGraph(view: WorkflowView, translations: TranslationsView | null, text: string): GraphMatch[] {
  const wanted = fold(text.trim());
  if (wanted === "") {
    return [];
  }
  const matches = (kind: "state" | "transition", entities: readonly { key: string; id: string; title: string }[]) => {
    const translated = translations?.[kind === "state" ? "states" : "transitions"] ?? {};
    return entities.flatMap(({ key, id, title }) => {
      const translation = Object.hasOwn(translated, key) ? translated[key]!.hits[0]?.text : undefined;
      const identifier = fold(id);
      const rank = identifier.startsWith(wanted)
        ? 0
        : identifier.includes(wanted)
          ? 1
          : [title, translation ?? ""].some((field) => fold(field).includes(wanted))
            ? 2
            : null;
      const match: GraphMatch = { ref: { kind, key }, id, title, ...(translation === undefined ? {} : { translation }) };
      return rank === null ? [] : [{ rank, match }];
    });
  };
  return (
    [...matches("state", view.states), ...matches("transition", view.transitions)]
      // The sort is stable: at equal rank, states first, in XML order.
      .sort((a, b) => a.rank - b.rank)
      .map(({ match }) => match)
  );
}

/**
 * The nodes to frame in order to show an entity: that of a state, or those linked
 * by the arrows of a transition. None for a transition without arrows.
 */
export function graphTargets(view: WorkflowView, ref: EntityRef): string[] {
  switch (ref.kind) {
    case "workflow":
      return [];
    case "state":
      return view.states.some(({ key }) => key === ref.key) ? [ref.key] : [];
    case "transition":
      return [
        ...new Set(
          view.edges.filter((edge) => edge.transitionKey === ref.key).flatMap(({ source, target }) => [source, target]),
        ),
      ];
  }
}
