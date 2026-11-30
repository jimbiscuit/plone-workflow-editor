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
  /** Les `definition.xml` connus : les modèles qu'on peut copier. */
  definitions: () => Promise<Definitions>;
  /** Écrit la déclaration ; remplacée pour tester l'échec. */
  apply?: typeof applyToDocument;
}

const SKELETON = "$(file) Squelette vide";
const LAYOUT_FILE = "definition.layout.json";

/**
 * Crée `workflows/<id>/definition.xml` à côté de `workflows.xml` et le déclare.
 * Le nouveau fichier est écrit sur le disque, sans jamais en écraser un.
 * `workflows.xml` n'est pas sauvegardé. Renvoie l'identifiant créé.
 */
export async function createWorkflow(
  document: vscode.TextDocument,
  context: CreationContext,
): Promise<string | undefined> {
  const { prompts } = context;
  const definitions = await context.definitions();
  const { tool } = read(document);
  const id = await prompts.input(
    "Identifiant du nouveau workflow",
    "",
    (value) =>
      declarationError(tool, value) ??
      (definitions.profile.has(value) ? `workflows/${value}/definition.xml existe déjà.` : undefined),
  );
  if (id === undefined) {
    return undefined;
  }
  const model = await prompts.pick<{ source: vscode.Uri | null }>(`Contenu de « ${id} »`, [
    { label: SKELETON, description: "un état « creation » et les variables standard", value: { source: null } },
    ...allDefinitions(definitions).map(({ folder, uri }) => ({
      label: `$(copy) Copie de ${folder}`,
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

  // Le XML a pu changer pendant les saisies : la déclaration part du texte courant.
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

/** Le texte de l'éditeur s'il a des changements non sauvegardés, sinon le fichier tel quel. */
async function textOf(uri: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
  if (open?.isDirty) {
    return open.getText();
  }
  // Le BOM et les fins de ligne sont gardés.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await vscode.workspace.fs.readFile(uri));
}

function copy(source: string, id: string, path: string): string {
  try {
    return copyDefinition(source, id);
  } catch (error) {
    // Sans cela, le message désignerait `workflows.xml`.
    if (error instanceof XmlError) {
      throw new OperationError(`${path} n'est pas un workflow lisible (ligne ${error.line}) : ${error.message}`);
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
 * Écrit le nouveau `definition.xml`, puis appelle `declare`. Si l'un des deux
 * échoue, ce qui vient d'être créé est retiré.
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
    throw new OperationError(`${vscode.workspace.asRelativePath(file)} existe déjà : rien n'est écrasé.`);
  }
  /** Ce qui n'existait pas, du plus profond au moins profond. */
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
        // Sans `recursive` : un dossier qui n'est pas vide reste.
        await vscode.workspace.fs.delete(uri, { recursive: false });
      } catch {
        // Pas créé, ou rempli par un autre.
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
      `Seul definition.xml a été copié. Le dossier source contient aussi : ${others.sort().join(", ")}.`,
    );
  }
}
