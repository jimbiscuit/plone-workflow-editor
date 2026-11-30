// Les marques des différences avec le dernier commit. Le signe et l'infobulle
// doublent la couleur ; leur forme carrée les distingue des anomalies, rondes.

import { createContext, type ReactNode } from "react";
import type { ChangeKind, EntityDiff, WorkflowDiff } from "../src/core/diff/types";

/** Celles de la dernière vue reçue ; `null` sans différence à montrer. */
export const ChangesContext = createContext<WorkflowDiff | null>(null);

const SYMBOLS: Record<ChangeKind, string> = { added: "+", modified: "~", deleted: "−" };
export const CHANGE_LABELS: Record<ChangeKind, string> = {
  added: "Ajouté depuis le dernier commit",
  modified: "Modifié depuis le dernier commit",
  deleted: "Supprimé depuis le dernier commit",
};

export const beforeText = (value: string): string => `Au dernier commit : ${value === "" ? "(vide)" : value}`;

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
  renamedFrom === null ? undefined : `Renommé (avant : ${renamedFrom})`;

export function EntityMark({ diff, className }: { diff: EntityDiff; className?: string }) {
  return <ChangeMark kind={diff.kind} detail={renameText(diff)} className={className} />;
}

/** Un élément supprimé : visible à son ancienne place, sans aucune action. */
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
