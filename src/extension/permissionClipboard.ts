import * as vscode from "vscode";
import type { PermissionClipboard } from "../core/view/permissions";

/**
 * The permission clipboard, common to the open workflow editors: you copy in one
 * file and paste into another. It disappears with the VS Code window.
 */
export class PermissionClipboardStore {
  private value: PermissionClipboard | null = null;
  private readonly changed = new vscode.EventEmitter<PermissionClipboard>();
  readonly onDidChange = this.changed.event;

  get current(): PermissionClipboard | null {
    return this.value;
  }

  copy(value: PermissionClipboard): void {
    this.value = value;
    this.changed.fire(value);
  }
}
