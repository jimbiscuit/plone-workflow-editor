import * as vscode from "vscode";
import type { DefinitionStatus } from "../core/protocol";
import { DEFINITION_VIEW_TYPE } from "../core/viewType";
import type { Prompts } from "./applyOperation";

/** The files of one kind in the open folder; replaced in integration tests. */
export type WorkspaceSearch = () => Thenable<vscode.Uri[]>;

export const searchWorkspace: WorkspaceSearch = () =>
  vscode.workspace.findFiles("**/workflows/*/definition.xml");

export const searchWorkflowsXml: WorkspaceSearch = () => vscode.workspace.findFiles("**/workflows.xml");

/** The known `definition.xml` files, by folder name. */
export interface Definitions {
  /** Those of `workflows/`, next to `workflows.xml`. */
  profile: Map<string, vscode.Uri>;
  workspace: Map<string, vscode.Uri[]>;
}

/**
 * The folder of a workflow has its name in the portal (the one `workflows.xml`
 * uses), with spaces becoming `_`. Its `workflow_id` may differ. `undefined`
 * for a name that cannot be a folder.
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

/** All known files, each one once, by folder name: the sources of a copy. */
export function allDefinitions({ profile, workspace }: Definitions): { folder: string; uri: vscode.Uri }[] {
  const local = new Set([...profile.values()].map(String));
  return [
    ...[...profile].map(([folder, uri]) => ({ folder, uri })),
    ...[...workspace].flatMap(([folder, uris]) =>
      uris.filter((uri) => !local.has(String(uri))).map((uri) => ({ folder, uri })),
    ),
  ].sort((a, b) => a.folder.localeCompare(b.folder) || a.uri.path.localeCompare(b.uri.path));
}

/** The files of a workflow: the one of the same profile takes precedence over the others. */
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

/** Opens a workflow in the node editor. If there are several files, asks which one. */
export async function openWorkflow(
  definitions: Definitions,
  workflowId: string,
  prompts: Prompts,
): Promise<void> {
  const found = candidates(definitions, workflowId);
  if (found.length === 0) {
    prompts.info(
      `No definition.xml found for “${workflowId}”, neither next to workflows.xml nor in the open folder. It may come from another package.`,
    );
    return;
  }
  const target =
    found.length === 1
      ? found[0]
      : await prompts.pick(
          `Several definition.xml files for “${workflowId}”`,
          found.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), value: uri })),
        );
  if (target) {
    await vscode.commands.executeCommand("vscode.openWith", target, DEFINITION_VIEW_TYPE);
  }
}

/**
 * The `workflows.xml` of the profile of a definition (`<profile>/workflows/<folder>/definition.xml`),
 * otherwise one of those in the open folder. If there are several, asks which one.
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
    // A profile may redefine only one workflow, without its own `workflows.xml`.
  }
  const found = [...(await search())].sort((a, b) => a.path.localeCompare(b.path));
  if (found.length === 0) {
    prompts.info("No workflows.xml found, neither in the profile of this definition nor in the open folder.");
    return undefined;
  }
  return found.length === 1
    ? found[0]
    : prompts.pick(
        "Several workflows.xml files",
        found.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), value: uri })),
      );
}
