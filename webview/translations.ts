import { createContext } from "react";
import type { EntityTranslation, TranslationsView } from "../src/core/i18n/translations";

/** Those of the last model; `null` while the `.po` are not loaded. */
export const TranslationsContext = createContext<TranslationsView | null>(null);

export function translationOf(
  translations: TranslationsView | null,
  kind: "state" | "transition",
  key: string,
): EntityTranslation | undefined {
  const entries = translations?.[kind === "state" ? "states" : "transitions"];
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** What the graph writes instead of the id, when translations are displayed. */
export interface GraphLabel {
  /** `null`: not found, the graph keeps the id. */
  text: string | null;
}

/** `undefined` outside this mode, or for an entity about which nothing is known yet. */
export function graphLabel(
  shown: TranslationsView | null,
  kind: "state" | "transition",
  key: string,
): GraphLabel | undefined {
  const found = translationOf(shown, kind, key);
  return found && { text: found.hits[0]?.text ?? null };
}
