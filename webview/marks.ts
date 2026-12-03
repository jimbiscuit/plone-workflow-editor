import type { MouseEvent } from "react";
import type { EntityRef } from "../src/core/view/workflowView";

/** A click with one of these keys adds a state to the multiple selection, or removes it. */
export const isMarking = (event: MouseEvent): boolean => event.ctrlKey || event.metaKey || event.shiftKey;

/** The first time, the already selected state is part of the selection. */
export function toggleMark(marked: readonly string[], selection: EntityRef, key: string): string[] {
  const base = marked.length > 0 ? marked : selection.kind === "state" ? [selection.key] : [];
  return base.includes(key) ? base.filter((other) => other !== key) : [...base, key];
}
