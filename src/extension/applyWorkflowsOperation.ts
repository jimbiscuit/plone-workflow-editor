import * as vscode from "vscode";
import { OperationError } from "../core/edit/shared";
import {
  planWorkflowsOperation,
  type Shapes,
  typeAt,
  typeIdError,
  workflowIdError,
  workflowsImpact,
  type WorkflowsOperation,
} from "../core/edit/workflowsOperations";
import { buildWorkflowTool } from "../core/model/workflows";
import type { WorkflowsRequest } from "../core/protocol";
import { buildWorkflowsView, citedWorkflows } from "../core/view/workflowsView";
import { parseXml } from "../core/xml/tree";
import { acceptLineEndings, applyToDocument, type Prompts, reportFailure } from "./applyOperation";
import { type CreationContext, createWorkflow } from "./createWorkflow";
import { allDefinitions } from "./definitionLocator";

export interface WorkflowsContext extends CreationContext {
  /** La mémoire des formes de ce document (voir `Shapes`) ; complétée après chaque écriture. */
  shapes: Map<string, string> & Shapes;
}

export interface WorkflowsOutcome {
  /** Le workflow qui vient d'être créé. */
  created?: string;
}

/**
 * Comme `runOperation` : saisies et confirmations, puis un seul `WorkspaceEdit`
 * calculé sur le texte du moment. `workflows.xml` n'est jamais sauvegardé.
 */
export async function runWorkflowsOperation(
  document: vscode.TextDocument,
  request: WorkflowsRequest,
  context: WorkflowsContext,
): Promise<WorkflowsOutcome> {
  const { prompts, shapes } = context;
  try {
    const before = read(document);
    if (!(await acceptLineEndings(document, context))) {
      return {};
    }
    if (request.type === "createWorkflow") {
      const created = await createWorkflow(document, context);
      return created === undefined ? {} : { created };
    }
    const operation = await complete(before, request, context);
    if (!operation) {
      return {};
    }

    // Le XML a pu changer pendant les saisies : tout est recalculé sur le texte courant.
    const { parsed, tool } = read(document);
    if (workflowsImpact(tool, operation) !== workflowsImpact(before.tool, operation)) {
      throw new OperationError("Le XML a changé pendant la confirmation. Recommencez.");
    }
    const { edits, shape } = planWorkflowsOperation(parsed, tool, operation, shapes);
    if (edits.length > 0) {
      await applyToDocument(document, edits);
      if (shape) {
        shapes.set(shape.after, shape.before);
      }
    }
  } catch (error) {
    reportFailure(error, prompts, "les workflows");
  }
  return {};
}

function read(document: vscode.TextDocument) {
  const parsed = parseXml(document.getText());
  return { parsed, tool: buildWorkflowTool(parsed) };
}

/** Demande ce qui manque à la requête. `undefined` : l'utilisateur renonce. */
async function complete(
  { parsed, tool }: ReturnType<typeof read>,
  request: Exclude<WorkflowsRequest, { type: "createWorkflow" }>,
  context: WorkflowsContext,
): Promise<WorkflowsOperation | undefined> {
  const { prompts } = context;
  /** Ceux que cite le fichier, et ceux qui ont un `definition.xml`. */
  const known = async () => [
    ...new Set([
      ...citedWorkflows(buildWorkflowsView(parsed, tool)),
      ...allDefinitions(await context.definitions()).map(({ folder }) => folder),
    ]),
  ];

  switch (request.type) {
    case "moveType": {
      const { typeId } = typeAt(tool, request.key);
      const chosen = await askWorkflow(prompts, `Workflow du type « ${typeId} »`, await known(), request.from);
      return chosen && { type: "assignType", key: request.key, from: request.from, to: chosen.id };
    }
    case "addType": {
      const typeId = await prompts.input("Nouveau type de contenu (type_id)", "", (value) =>
        typeIdError(tool, value),
      );
      if (typeId === undefined) {
        return undefined;
      }
      if (request.workflowId !== undefined) {
        return { type: "addType", typeId, workflowId: request.workflowId };
      }
      const chosen = await askWorkflow(prompts, `Workflow du type « ${typeId} »`, await known(), undefined);
      return chosen && { type: "addType", typeId, workflowId: chosen.id };
    }
    case "removeType": {
      const confirmed = await prompts.confirm(
        `Supprimer le type « ${typeAt(tool, request.key).typeId} » de <bindings> ?`,
        workflowsImpact(tool, request)!,
        "Supprimer",
      );
      return confirmed ? request : undefined;
    }
    default:
      return request;
  }
}

/**
 * Un des workflows connus, un identifiant saisi, ou « Sans workflow » (`id`
 * vaut alors `null`). `current`, celui d'aujourd'hui, n'est pas proposé :
 * `undefined` pour un nouveau type.
 */
async function askWorkflow(
  prompts: Prompts,
  title: string,
  known: string[],
  current: string | null | undefined,
): Promise<{ id: string | null } | undefined> {
  const typed = Symbol("autre");
  const chosen = await prompts.pick<{ id: string | null | typeof typed }>(title, [
    ...known
      .filter((id) => id !== current)
      .sort((a, b) => a.localeCompare(b))
      .map((id) => ({ label: id, value: { id } })),
    { label: "$(edit) Autre identifiant…", value: { id: typed } },
    ...(current === null ? [] : [{ label: "$(circle-slash) Sans workflow", value: { id: null } }]),
  ]);
  if (!chosen) {
    return undefined;
  }
  if (chosen.id !== typed) {
    return { id: chosen.id };
  }
  const id = await prompts.input(title, "", workflowIdError);
  return id === undefined ? undefined : { id };
}
