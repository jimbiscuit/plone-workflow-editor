import * as vscode from "vscode";
import type { DefinitionStatus } from "../core/protocol";
import { DEFINITION_VIEW_TYPE } from "../core/viewType";
import type { Prompts } from "./applyOperation";

/** Les fichiers d'une sorte dans le dossier ouvert ; remplacée dans les tests d'intégration. */
export type WorkspaceSearch = () => Thenable<vscode.Uri[]>;

export const searchWorkspace: WorkspaceSearch = () =>
  vscode.workspace.findFiles("**/workflows/*/definition.xml");

export const searchWorkflowsXml: WorkspaceSearch = () => vscode.workspace.findFiles("**/workflows.xml");

/** Les `definition.xml` connus, par nom de dossier. */
export interface Definitions {
  /** Ceux de `workflows/`, à côté de `workflows.xml`. */
  profile: Map<string, vscode.Uri>;
  workspace: Map<string, vscode.Uri[]>;
}

/**
 * Le dossier d'un workflow porte son nom dans le portail (celui qu'emploie
 * `workflows.xml`), les espaces devenant des `_`. Son `workflow_id` peut
 * différer. `undefined` pour un nom qui ne peut pas être un dossier.
 */
export function folderName(workflowId: string): string | undefined {
  const name = workflowId.replace(/ /g, "_");
  return name === "" || name === "." || name === ".." || /[\\/]/.test(name) ? undefined : name;
}

export async function findDefinitions(workflowsXml: vscode.Uri, search: WorkspaceSearch): Promise<Definitions> {
  const [profile, found] = await Promise.all([profileDefinitions(workflowsXml), search()]);
  const workspace = new Map<string, vscode.Uri[]>();
  for (const uri of [...found].sort((a, b) => a.path.localeCompare(b.path))) {
    const folder = uri.path.split("/").at(-2)!;
    workspace.set(folder, [...(workspace.get(folder) ?? []), uri]);
  }
  return { profile, workspace };
}

async function profileDefinitions(workflowsXml: vscode.Uri): Promise<Map<string, vscode.Uri>> {
  const directory = vscode.Uri.joinPath(workflowsXml, "..", "workflows");
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(directory);
  } catch {
    return new Map();
  }
  const definitions = await Promise.all(
    entries.map(async ([name]): Promise<[string, vscode.Uri] | undefined> => {
      const uri = vscode.Uri.joinPath(directory, name, "definition.xml");
      try {
        await vscode.workspace.fs.stat(uri);
        return [name, uri];
      } catch {
        return undefined;
      }
    }),
  );
  return new Map(definitions.filter((entry) => entry !== undefined));
}

/** Tous les fichiers connus, chacun une fois, par nom de dossier : les sources d'une copie. */
export function allDefinitions({ profile, workspace }: Definitions): { folder: string; uri: vscode.Uri }[] {
  const local = new Set([...profile.values()].map(String));
  return [
    ...[...profile].map(([folder, uri]) => ({ folder, uri })),
    ...[...workspace].flatMap(([folder, uris]) =>
      uris.filter((uri) => !local.has(String(uri))).map((uri) => ({ folder, uri })),
    ),
  ].sort((a, b) => a.folder.localeCompare(b.folder) || a.uri.path.localeCompare(b.uri.path));
}

/** Les fichiers d'un workflow : celui du même profil prime sur les autres. */
function candidates(definitions: Definitions, workflowId: string): vscode.Uri[] {
  const folder = folderName(workflowId);
  if (folder === undefined) {
    return [];
  }
  const local = definitions.profile.get(folder);
  return local ? [local] : (definitions.workspace.get(folder) ?? []);
}

export function definitionStatus(definitions: Definitions, workflowId: string): DefinitionStatus {
  const folder = folderName(workflowId);
  if (folder !== undefined && definitions.profile.has(folder)) {
    return "profile";
  }
  return candidates(definitions, workflowId).length > 0 ? "workspace" : "missing";
}

/** Ouvre un workflow dans l'éditeur nodal. S'il y a plusieurs fichiers, demande lequel. */
export async function openWorkflow(
  definitions: Definitions,
  workflowId: string,
  prompts: Prompts,
): Promise<void> {
  const found = candidates(definitions, workflowId);
  if (found.length === 0) {
    prompts.info(
      `Aucun definition.xml trouvé pour « ${workflowId} », ni à côté de workflows.xml ni dans le dossier ouvert. Il vient peut-être d'un autre paquet.`,
    );
    return;
  }
  const target =
    found.length === 1
      ? found[0]
      : await prompts.pick(
          `Plusieurs definition.xml pour « ${workflowId} »`,
          found.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), value: uri })),
        );
  if (target) {
    await vscode.commands.executeCommand("vscode.openWith", target, DEFINITION_VIEW_TYPE);
  }
}

/**
 * Le `workflows.xml` du profil d'une définition (`<profil>/workflows/<dossier>/definition.xml`),
 * sinon un de ceux du dossier ouvert. S'il y en a plusieurs, demande lequel.
 */
export async function findWorkflowsXml(
  definition: vscode.Uri,
  prompts: Prompts,
  search: WorkspaceSearch = searchWorkflowsXml,
): Promise<vscode.Uri | undefined> {
  const local = vscode.Uri.joinPath(definition, "..", "..", "..", "workflows.xml");
  try {
    await vscode.workspace.fs.stat(local);
    return local;
  } catch {
    // Un profil peut ne redéfinir qu'un workflow, sans son propre `workflows.xml`.
  }
  const found = [...(await search())].sort((a, b) => a.path.localeCompare(b.path));
  if (found.length === 0) {
    prompts.info("Aucun workflows.xml trouvé, ni dans le profil de cette définition ni dans le dossier ouvert.");
    return undefined;
  }
  return found.length === 1
    ? found[0]
    : prompts.pick(
        "Plusieurs workflows.xml",
        found.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), value: uri })),
      );
}
