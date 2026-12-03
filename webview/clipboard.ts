// The permission clipboard, as seen by the webview. The extension keeps it and
// shares it between editors: copying sends it the value, which comes back.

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
      return `permissions of “${clipboard.sourceId}”`;
    case "permission":
      return `“${clipboard.permission}” of “${clipboard.sourceId}”`;
    case "role":
      return `role “${clipboard.role}” of “${clipboard.sourceId}”`;
    case "cells":
      return `range of ${clipboard.values.length} × ${clipboard.values[0]!.length} cells`;
  }
}

/** The states targeted by an action on `key`: the whole multiple selection, if it is part of it. */
export const targetsOf = (marked: readonly string[], key: string): string[] =>
  marked.includes(key) ? [...marked] : [key];

/** The permissions, in the menu of a state or of a matrix header. */
export function permissionItems(
  view: WorkflowView,
  clipboard: PermissionClipboard | null,
  source: string,
  targets: readonly string[],
  showRoles: (stateKey: string) => void,
): MenuItem[] {
  return [
    // Viewing and copying modify nothing: they remain possible on invalid XML.
    { label: "Show permissions by role", always: true, action: () => showRoles(source) },
    { label: "Copy the permissions", always: true, action: () => copy(copyState(view, source)) },
    ...pasteActions(view, clipboard, targets).map(({ label, operation }) => ({
      label,
      action: () => sendOperation(operation),
    })),
  ];
}
