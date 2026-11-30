import type { MouseEvent } from "react";
import type { EntityRef } from "../src/core/view/workflowView";

/** Un clic avec l'une de ces touches ajoute un état à la sélection multiple, ou l'en retire. */
export const isMarking = (event: MouseEvent): boolean => event.ctrlKey || event.metaKey || event.shiftKey;

/** La première fois, l'état déjà sélectionné fait partie de la sélection. */
export function toggleMark(marked: readonly string[], selection: EntityRef, key: string): string[] {
  const base = marked.length > 0 ? marked : selection.kind === "state" ? [selection.key] : [];
  return base.includes(key) ? base.filter((other) => other !== key) : [...base, key];
}
