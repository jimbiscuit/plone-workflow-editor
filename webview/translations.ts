import { createContext } from "react";
import type { EntityTranslation, TranslationsView } from "../src/core/i18n/translations";

/** Celles du dernier modèle ; `null` tant que les `.po` ne sont pas chargés. */
export const TranslationsContext = createContext<TranslationsView | null>(null);

export function translationOf(
  translations: TranslationsView | null,
  kind: "state" | "transition",
  key: string,
): EntityTranslation | undefined {
  const entries = translations?.[kind === "state" ? "states" : "transitions"];
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** Ce que le graphe écrit à la place de l'identifiant, quand les traductions sont affichées. */
export interface GraphLabel {
  /** `null` : introuvable, le graphe garde l'identifiant. */
  text: string | null;
}

/** `undefined` hors de ce mode, ou pour une entité dont rien n'est encore connu. */
export function graphLabel(
  shown: TranslationsView | null,
  kind: "state" | "transition",
  key: string,
): GraphLabel | undefined {
  const found = translationOf(shown, kind, key);
  return found && { text: found.hits[0]?.text ?? null };
}
