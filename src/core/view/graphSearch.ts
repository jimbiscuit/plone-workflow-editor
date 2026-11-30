// La recherche du graphe : les états et les transitions qui répondent à un texte,
// et les nœuds à cadrer pour les montrer. Pur : la webview s'en sert.

import type { TranslationsView } from "../i18n/translations";
import { fold } from "./text";
import type { EntityRef, WorkflowView } from "./workflowView";

export interface GraphMatch {
  ref: Exclude<EntityRef, { kind: "workflow" }>;
  id: string;
  title: string;
  /** La traduction dans la langue affichée, si elle est trouvée. */
  translation?: string;
}

/**
 * Les états puis les transitions dont l'identifiant, le titre ou la traduction
 * contient `text`, sans casse ni accents. D'abord les identifiants qui commencent
 * par lui, puis ceux qui le contiennent, puis les autres.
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
      // Le tri est stable : à rang égal, les états d'abord, dans l'ordre du XML.
      .sort((a, b) => a.rank - b.rank)
      .map(({ match }) => match)
  );
}

/**
 * Les nœuds à cadrer pour montrer une entité : celui d'un état, ou ceux que
 * relient les flèches d'une transition. Aucun pour une transition sans flèche.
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
