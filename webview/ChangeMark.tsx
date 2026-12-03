// The marks of the differences with the last commit. The sign and the tooltip
// double the color; their square shape tells them apart from the round problems.

import { createContext, type ReactNode } from "react";
import type { ChangeKind, EntityDiff, WorkflowDiff } from "../src/core/diff/types";

/** Those of the last view received; `null` without differences to show. */
export const ChangesContext = createContext<WorkflowDiff | null>(null);

const SYMBOLS: Record<ChangeKind, string> = { added: "+", modified: "~", deleted: "−" };
export const CHANGE_LABELS: Record<ChangeKind, string> = {
  added: "Added since the last commit",
  modified: "Modified since the last commit",
  deleted: "Deleted since the last commit",
};

export const beforeText = (value: string): string => `At the last commit: ${value === "" ? "(empty)" : value}`;

export function ChangeMark({ kind, detail, className }: { kind: ChangeKind; detail?: string; className?: string }) {
  const text = detail ? `${CHANGE_LABELS[kind]}\n${detail}` : CHANGE_LABELS[kind];
  return (
    <span
      className={["change-mark", kind, className].filter(Boolean).join(" ")}
      role="img"
      aria-label={text}
      title={text}
    >
      {SYMBOLS[kind]}
    </span>
  );
}

export const renameText = ({ renamedFrom }: EntityDiff): string | undefined =>
  renamedFrom === null ? undefined : `Renamed (previously: ${renamedFrom})`;

export function EntityMark({ diff, className }: { diff: EntityDiff; className?: string }) {
  return <ChangeMark kind={diff.kind} detail={renameText(diff)} className={className} />;
}

/** A deleted element: visible at its former place, without any action. */
export function RemovedRow({ children }: { children: ReactNode }) {
  return (
    <span className="removed-row change-bar deleted">
      <ChangeMark kind="deleted" />
      <span className="removed-text">{children}</span>
    </span>
  );
}

export function RemovedValues({ values }: { values: string[] }) {
  if (values.length === 0) {
    return null;
  }
  return (
    <span className="removed-values">
      {values.map((value) => (
        <RemovedRow key={value}>{value}</RemovedRow>
      ))}
    </span>
  );
}
