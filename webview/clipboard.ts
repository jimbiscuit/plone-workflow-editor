// Le presse-papiers des permissions, vu de la webview. L'extension le garde et le
// partage entre les éditeurs : copier lui envoie la valeur, qui revient.

import { createContext } from "react";
import { copyState, pasteActions, type PermissionClipboard } from "../src/core/view/permissions";
import type { WorkflowView } from "../src/core/view/workflowView";
import type { MenuItem } from "./ContextMenu";
import { sendOperation } from "./editing";
import { postMessage } from "./vscodeApi";

export const ClipboardContext = createContext<PermissionClipboard | null>(null);

export function copy(clipboard: PermissionClipboard | null): void {
  if (clipboard) {
    postMessage({ type: "copy", clipboard });
  }
}

export function describeClipboard(clipboard: PermissionClipboard): string {
  switch (clipboard.kind) {
    case "state":
      return `permissions de « ${clipboard.sourceId} »`;
    case "permission":
      return `« ${clipboard.permission} » de « ${clipboard.sourceId} »`;
    case "role":
      return `rôle « ${clipboard.role} » de « ${clipboard.sourceId} »`;
    case "cells":
      return `plage de ${clipboard.values.length} × ${clipboard.values[0]!.length} cases`;
  }
}

/** Les états visés par une action sur `key` : toute la sélection multiple, s'il en fait partie. */
export const targetsOf = (marked: readonly string[], key: string): string[] =>
  marked.includes(key) ? [...marked] : [key];

/** Les permissions, dans le menu d'un état ou d'un en-tête de la matrice. */
export function permissionItems(
  view: WorkflowView,
  clipboard: PermissionClipboard | null,
  source: string,
  targets: readonly string[],
  showRoles: (stateKey: string) => void,
): MenuItem[] {
  return [
    // Voir et copier ne modifient rien : ils restent possibles sur un XML invalide.
    { label: "Voir les permissions par rôle", always: true, action: () => showRoles(source) },
    { label: "Copier les permissions", always: true, action: () => copy(copyState(view, source)) },
    ...pasteActions(view, clipboard, targets).map(({ label, operation }) => ({
      label,
      action: () => sendOperation(operation),
    })),
  ];
}
