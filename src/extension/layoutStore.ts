import * as vscode from "vscode";
import { isPositions, parseLayoutFile, type Positions, serializeLayout } from "../core/layout/positions";

export type LayoutMode = "auto" | "file" | "workspaceState";

export const LAYOUT_SETTING = "ploneWorkflow.layout.mode";

/** Node positions of a `definition.xml`, according to `ploneWorkflow.layout.mode`. */
export class LayoutStore {
  /** Writes in series: two moves close together do not step on each other. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly state: vscode.Memento,
    private readonly warn: (message: string) => void = (message) =>
      void vscode.window.showWarningMessage(message),
  ) {}

  mode(uri: vscode.Uri): LayoutMode {
    const mode = vscode.workspace.getConfiguration(undefined, uri).get<string>(LAYOUT_SETTING);
    return mode === "auto" || mode === "file" ? mode : "workspaceState";
  }

  async load(uri: vscode.Uri): Promise<Positions> {
    // Waits for pending writes.
    await this.queue;
    switch (this.mode(uri)) {
      case "auto":
        return {};
      case "workspaceState":
        return this.stored(uri);
      case "file":
        return (await this.readLayoutFile(layoutFileUri(uri)))?.positions ?? {};
    }
  }

  /** Adds or replaces these positions. The entries of other nodes are kept. */
  save(uri: vscode.Uri, positions: Positions): Promise<void> {
    const mode = this.mode(uri);
    const result = this.queue.then(async () => {
      if (mode === "workspaceState") {
        await this.state.update(stateKey(uri), { ...this.stored(uri), ...positions });
      } else if (mode === "file") {
        await this.writeLayoutFile(layoutFileUri(uri), positions);
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * Forgets the positions and arrow offsets, in the current mode.
   * False if they could not be erased.
   */
  reset(uri: vscode.Uri): Promise<boolean> {
    const mode = this.mode(uri);
    const result = this.queue.then(async () => {
      if (mode === "workspaceState") {
        await this.state.update(stateKey(uri), undefined);
        return true;
      }
      return mode === "auto" || this.deleteLayoutFile(layoutFileUri(uri));
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** For a deleted definition: its layout file goes with its folder, not what the workspace keeps. */
  forget(uri: vscode.Uri): Promise<void> {
    const result = this.queue.then(async () => {
      await this.state.update(stateKey(uri), undefined);
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * After an edit: copies positions to the new keys (new → old) and adds
   * `positions`. The old entries stay, for undo. Only writes if positions are
   * already stored: an edit does not create `definition.layout.json`.
   */
  async carryOver(uri: vscode.Uri, copies: Record<string, string>, positions: Positions): Promise<void> {
    if (Object.keys(copies).length === 0 && Object.keys(positions).length === 0) {
      return;
    }
    const stored = await this.load(uri);
    if (Object.keys(stored).length === 0) {
      return;
    }
    // All copies start from the positions before the edit.
    const copied = Object.entries(copies).flatMap(([key, from]) => {
      const position = Object.hasOwn(stored, from) ? stored[from] : undefined;
      return position ? [[key, position] as const] : [];
    });
    const changes = { ...Object.fromEntries(copied), ...positions };
    if (Object.keys(changes).length > 0) {
      await this.save(uri, changes);
    }
  }

  private stored(uri: vscode.Uri): Positions {
    const value = this.state.get<unknown>(stateKey(uri));
    return isPositions(value) ? value : {};
  }

  /** `undefined` if the file exists but cannot be read: it must then not be overwritten. */
  private async readLayoutFile(file: vscode.Uri): Promise<{ positions: Positions; text?: string } | undefined> {
    let text: string;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        return { positions: {} };
      }
      this.warn(`Cannot read ${vscode.workspace.asRelativePath(file)}: ${String(error)}`);
      return undefined;
    }
    const positions = parseLayoutFile(text);
    if (!positions) {
      this.warn(
        `${vscode.workspace.asRelativePath(file)} is unreadable: it will not be modified. Fix it or delete it.`,
      );
      return undefined;
    }
    return { positions, text };
  }

  private async writeLayoutFile(file: vscode.Uri, positions: Positions): Promise<void> {
    // No writing next to a read-only version (git diff, for example).
    if (!vscode.workspace.fs.isWritableFileSystem(file.scheme)) {
      return;
    }
    const current = await this.readLayoutFile(file);
    if (!current) {
      return;
    }
    const text = serializeLayout({ ...current.positions, ...positions });
    if (text === current.text) {
      return;
    }
    try {
      await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(text));
    } catch (error) {
      this.warn(`Cannot write ${vscode.workspace.asRelativePath(file)}: ${String(error)}`);
    }
  }

  private async deleteLayoutFile(file: vscode.Uri): Promise<boolean> {
    // Next to a read-only version, there is nothing to erase.
    if (!vscode.workspace.fs.isWritableFileSystem(file.scheme)) {
      return true;
    }
    const current = await this.readLayoutFile(file);
    // Unreadable: as when writing, it is not touched.
    if (!current) {
      return false;
    }
    if (current.text === undefined) {
      return true;
    }
    try {
      await vscode.workspace.fs.delete(file);
      return true;
    } catch (error) {
      this.warn(`Cannot delete ${vscode.workspace.asRelativePath(file)}: ${String(error)}`);
      return false;
    }
  }
}

/** `definition.layout.json`, next to `definition.xml`. */
export function layoutFileUri(uri: vscode.Uri): vscode.Uri {
  return uri.with({ path: `${uri.path.replace(/\.xml$/i, "")}.layout.json` });
}

const stateKey = (uri: vscode.Uri) => `layout:${uri.toString()}`;
