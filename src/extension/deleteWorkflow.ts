import * as vscode from "vscode";
import { OperationError } from "../core/edit/shared";
import { planWorkflowsOperation } from "../core/edit/workflowsOperations";
import { buildWorkflowTool } from "../core/model/workflows";
import { buildWorkflowsView, citedWorkflows } from "../core/view/workflowsView";
import { parseXml } from "../core/xml/tree";
import { applyToDocument, type EditContext } from "./applyOperation";
import { type Definitions, folderName } from "./definitionLocator";

export interface DeletionContext extends EditContext {
  definitions: () => Promise<Definitions>;
  /** Removes the declaration; replaced to test failure. */
  apply?: typeof applyToDocument;
  /** Forgets what is kept about a deleted `definition.xml`, outside its folder. */
  forgetDefinition: (definition: vscode.Uri) => Promise<void>;
}

/** Beyond this, the confirmation only counts the files. */
const LISTED_FILES = 15;

/**
 * Removes the declaration of a workflow from `workflows.xml`, then permanently
 * deletes its folder `workflows/<folder>/`, next to this `workflows.xml` only:
 * the files of other profiles are never touched. `workflows.xml` is not saved.
 */
export async function deleteWorkflow(
  document: vscode.TextDocument,
  workflowId: string,
  context: DeletionContext,
): Promise<void> {
  const { prompts } = context;
  const definitions = await context.definitions();
  // A refusal of the edit comes before any question.
  const asked = await prepare(document, workflowId, definitions);
  const confirmed = await prompts.confirm(
    `Delete workflow “${workflowId}”?`,
    asked.detail,
    asked.directory ? "Delete permanently" : "Delete",
  );
  if (!confirmed) {
    return;
  }

  // The XML and the files may have changed during the confirmation.
  const { edits, directory, definition, detail } = await prepare(document, workflowId, definitions);
  if (detail !== asked.detail) {
    throw new OperationError("The XML or the files changed during the confirmation. Try again.");
  }
  // The XML first: if it fails, no file is lost.
  await (context.apply ?? applyToDocument)(document, edits);
  if (!directory) {
    return;
  }
  // An editor left open could write its file again.
  await closeTabs(directory);
  try {
    await vscode.workspace.fs.delete(directory, { recursive: true, useTrash: false });
  } catch (error) {
    throw new OperationError(
      `The declaration is removed, but ${vscode.workspace.asRelativePath(directory)} could not be deleted (undo restores the declaration). ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await context.forgetDefinition(definition!);
}

/** The edit, the folder to delete if any, and the text of the confirmation. */
async function prepare(document: vscode.TextDocument, workflowId: string, definitions: Definitions) {
  const parsed = parseXml(document.getText());
  const tool = buildWorkflowTool(parsed);
  const { edits } = planWorkflowsOperation(parsed, tool, { type: "deleteWorkflow", workflowId });
  const removal = "Its declaration is removed from workflows.xml, which is not saved.";
  const kept = (reason: string) => ({
    edits,
    directory: undefined,
    definition: undefined,
    detail: `${removal}\n\nNo file is deleted: ${reason}`,
  });

  const folder = folderName(workflowId);
  const definition = folder === undefined ? undefined : definitions.profile.get(folder);
  if (!definition) {
    return kept("there is no definition.xml for it next to workflows.xml.");
  }
  const sharing = citedWorkflows(buildWorkflowsView(parsed, tool)).find(
    (id) => id !== workflowId && folderName(id) === folder,
  );
  if (sharing !== undefined) {
    return kept(`the folder workflows/${folder}/ is also the one of “${sharing}”.`);
  }

  const directory = vscode.Uri.joinPath(definition, "..");
  const path = `workflows/${folder}/`;
  if ((await vscode.workspace.fs.stat(directory)).type & vscode.FileType.SymbolicLink) {
    throw new OperationError(`${path} is a symbolic link: delete this workflow by hand.`);
  }
  const unsaved = vscode.workspace.textDocuments.find((open) => open.isDirty && isInside(directory, open.uri));
  if (unsaved) {
    throw new OperationError(
      `${vscode.workspace.asRelativePath(unsaved.uri)} has unsaved changes: save or revert it first.`,
    );
  }
  const files = (await listFiles(directory, "")).sort();
  const listed = files.slice(0, LISTED_FILES);
  if (files.length > listed.length) {
    listed.push(`and ${files.length - listed.length} more`);
  }
  return {
    edits,
    directory,
    definition,
    // The count also tells apart two lists truncated the same way.
    detail: `${removal}\n\nThe folder ${path} is permanently deleted, with ${files.length === 1 ? "1 file" : `${files.length} files`}:\n${listed.join("\n")}\n\nThis cannot be undone: undo only restores the declaration.`,
  };
}

/** The paths relative to `directory`. A symbolic link is listed, not followed. */
async function listFiles(directory: vscode.Uri, prefix: string): Promise<string[]> {
  const entries = await vscode.workspace.fs.readDirectory(directory);
  const files = await Promise.all(
    entries.map(async ([name, type]) =>
      type === vscode.FileType.Directory
        ? listFiles(vscode.Uri.joinPath(directory, name), `${prefix}${name}/`)
        : [prefix + name],
    ),
  );
  return files.flat();
}

const isInside = (directory: vscode.Uri, uri: vscode.Uri) =>
  uri.scheme === directory.scheme && uri.path.startsWith(`${directory.path}/`);

/** Closes the editors of the files of a folder, including the diffs that show them. */
async function closeTabs(directory: vscode.Uri): Promise<void> {
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(({ input }) => {
      const uri =
        input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom
          ? input.uri
          : input instanceof vscode.TabInputTextDiff
            ? input.modified
            : undefined;
      return uri !== undefined && isInside(directory, uri);
    });
  if (tabs.length > 0) {
    await vscode.window.tabGroups.close(tabs);
  }
}
