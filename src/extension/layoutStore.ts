import * as vscode from "vscode";
import { isPositions, parseLayoutFile, type Positions, serializeLayout } from "../core/layout/positions";

export type LayoutMode = "auto" | "file" | "workspaceState";

export const LAYOUT_SETTING = "ploneWorkflow.layout.mode";

/** Positions des nœuds d'un `definition.xml`, selon `ploneWorkflow.layout.mode`. */
export class LayoutStore {
  /** Écritures en série : deux déplacements rapprochés ne se marchent pas dessus. */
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
    // Attend les écritures en cours.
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

  /** Ajoute ou remplace ces positions. Les entrées des autres nœuds sont gardées. */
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
   * Oublie les positions et les décalages des flèches, dans le mode en cours.
   * Faux s'il n'a pas été possible de les effacer.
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

  /**
   * Après une édition : copie des positions vers les nouvelles clés (nouvelle →
   * ancienne) et ajoute `positions`. Les anciennes entrées restent, pour
   * l'annulation. N'écrit que si des positions sont déjà mémorisées : une édition
   * ne crée pas `definition.layout.json`.
   */
  async carryOver(uri: vscode.Uri, copies: Record<string, string>, positions: Positions): Promise<void> {
    if (Object.keys(copies).length === 0 && Object.keys(positions).length === 0) {
      return;
    }
    const stored = await this.load(uri);
    if (Object.keys(stored).length === 0) {
      return;
    }
    // Toutes les copies partent des positions d'avant l'édition.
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

  /** `undefined` si le fichier existe mais ne peut pas être lu : il ne faut alors pas l'écraser. */
  private async readLayoutFile(file: vscode.Uri): Promise<{ positions: Positions; text?: string } | undefined> {
    let text: string;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        return { positions: {} };
      }
      this.warn(`Lecture impossible de ${vscode.workspace.asRelativePath(file)} : ${String(error)}`);
      return undefined;
    }
    const positions = parseLayoutFile(text);
    if (!positions) {
      this.warn(
        `${vscode.workspace.asRelativePath(file)} est illisible : il ne sera pas modifié. Corrigez-le ou supprimez-le.`,
      );
      return undefined;
    }
    return { positions, text };
  }

  private async writeLayoutFile(file: vscode.Uri, positions: Positions): Promise<void> {
    // Pas d'écriture à côté d'une version en lecture seule (diff git, par exemple).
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
      this.warn(`Écriture impossible de ${vscode.workspace.asRelativePath(file)} : ${String(error)}`);
    }
  }

  private async deleteLayoutFile(file: vscode.Uri): Promise<boolean> {
    // À côté d'une version en lecture seule, il n'y a rien à effacer.
    if (!vscode.workspace.fs.isWritableFileSystem(file.scheme)) {
      return true;
    }
    const current = await this.readLayoutFile(file);
    // Illisible : comme à l'écriture, il n'est pas touché.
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
      this.warn(`Suppression impossible de ${vscode.workspace.asRelativePath(file)} : ${String(error)}`);
      return false;
    }
  }
}

/** `definition.layout.json`, à côté de `definition.xml`. */
export function layoutFileUri(uri: vscode.Uri): vscode.Uri {
  return uri.with({ path: `${uri.path.replace(/\.xml$/i, "")}.layout.json` });
}

const stateKey = (uri: vscode.Uri) => `layout:${uri.toString()}`;
