import * as vscode from "vscode";
import { copyDefinition, skeletonDefinition } from "../core/edit/newWorkflow";
import { OperationError } from "../core/edit/shared";
import { declarationError, planWorkflowsOperation } from "../core/edit/workflowsOperations";
import { buildWorkflowTool } from "../core/model/workflows";
import { XmlError } from "../core/xml/errors";
import { parseXml } from "../core/xml/tree";
import { applyToDocument, type EditContext, type Prompts } from "./applyOperation";
import { allDefinitions, type Definitions } from "./definitionLocator";

export interface CreationContext extends EditContext {
  /** The known `definition.xml` files: the templates that can be copied. */
  definitions: () => Promise<Definitions>;
  /** Writes the declaration; replaced to test failure. */
  apply?: typeof applyToDocument;
}

const SKELETON = "$(file) Empty skeleton";
const LAYOUT_FILE = "definition.layout.json";

/**
 * Creates `workflows/<id>/definition.xml` next to `workflows.xml` and declares it.
 * The new file is written to disk, without ever overwriting one.
 * `workflows.xml` is not saved. Returns the created id.
 */
export async function createWorkflow(
  document: vscode.TextDocument,
  context: CreationContext,
): Promise<string | undefined> {
  const { prompts } = context;
  const definitions = await context.definitions();
  const { tool } = read(document);
  const id = await prompts.input(
    "Id of the new workflow",
    "",
    (value) =>
      declarationError(tool, value) ??
      (definitions.profile.has(value) ? `workflows/${value}/definition.xml already exists.` : undefined),
  );
  if (id === undefined) {
    return undefined;
  }
  const model = await prompts.pick<{ source: vscode.Uri | null }>(`Content of “${id}”`, [
    { label: SKELETON, description: "a “creation” state and the standard variables", value: { source: null } },
    ...allDefinitions(definitions).map(({ folder, uri }) => ({
      label: `$(copy) Copy of ${folder}`,
      description: vscode.workspace.asRelativePath(uri),
      value: { source: uri },
    })),
  ]);
  if (!model) {
    return undefined;
  }
  const content = model.source
    ? copy(await textOf(model.source), id, vscode.workspace.asRelativePath(model.source))
    : skeletonDefinition(id, read(document).parsed.eol);

  // The XML may have changed during the inputs: the declaration starts from the current text.
  const { parsed, tool: current } = read(document);
  const { edits } = planWorkflowsOperation(parsed, current, { type: "declareWorkflow", workflowId: id });
  await writeWith(document.uri, id, content, () => (context.apply ?? applyToDocument)(document, edits));
  if (model.source) {
    await warnAboutOtherFiles(model.source, prompts);
  }
  return id;
}

function read(document: vscode.TextDocument) {
  const parsed = parseXml(document.getText());
  return { parsed, tool: buildWorkflowTool(parsed) };
}

/** The editor text if it has unsaved changes, otherwise the file as is. */
async function textOf(uri: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
  if (open?.isDirty) {
    return open.getText();
  }
  // The BOM and line endings are kept.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await vscode.workspace.fs.readFile(uri));
}

function copy(source: string, id: string, path: string): string {
  try {
    return copyDefinition(source, id);
  } catch (error) {
    // Without this, the message would designate `workflows.xml`.
    if (error instanceof XmlError) {
      throw new OperationError(`${path} is not a readable workflow (line ${error.line}): ${error.message}`);
    }
    throw error;
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes the new `definition.xml`, then calls `declare`. If either one fails,
 * what has just been created is removed.
 */
async function writeWith(
  workflowsXml: vscode.Uri,
  id: string,
  content: string,
  declare: () => Promise<void>,
): Promise<void> {
  const parent = vscode.Uri.joinPath(workflowsXml, "..", "workflows");
  const directory = vscode.Uri.joinPath(parent, id);
  const file = vscode.Uri.joinPath(directory, "definition.xml");
  if (await exists(file)) {
    throw new OperationError(`${vscode.workspace.asRelativePath(file)} already exists: nothing is overwritten.`);
  }
  /** What did not exist, from the deepest to the shallowest. */
  const created: vscode.Uri[] = [file];
  for (const folder of [directory, parent]) {
    if (!(await exists(folder))) {
      created.push(folder);
    }
  }
  try {
    await vscode.workspace.fs.createDirectory(directory);
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(content));
    await declare();
  } catch (error) {
    for (const uri of created) {
      try {
        // Without `recursive`: a folder that is not empty stays.
        await vscode.workspace.fs.delete(uri, { recursive: false });
      } catch {
        // Not created, or filled by someone else.
      }
    }
    throw error;
  }
}

async function warnAboutOtherFiles(source: vscode.Uri, prompts: Prompts): Promise<void> {
  const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(source, ".."));
  const others = entries.map(([name]) => name).filter((name) => name !== "definition.xml" && name !== LAYOUT_FILE);
  if (others.length > 0) {
    prompts.info(
      `Only definition.xml was copied. The source folder also contains: ${others.sort().join(", ")}.`,
    );
  }
}
