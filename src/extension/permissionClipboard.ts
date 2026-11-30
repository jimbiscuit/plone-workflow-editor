import * as vscode from "vscode";
import type { PermissionClipboard } from "../core/view/permissions";

/**
 * Le presse-papiers des permissions, commun aux éditeurs de workflow ouverts :
 * on copie dans un fichier et on colle dans un autre. Il disparaît avec la
 * fenêtre de VS Code.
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
