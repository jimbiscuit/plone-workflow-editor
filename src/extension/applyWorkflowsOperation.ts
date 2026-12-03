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
import { type DeletionContext, deleteWorkflow } from "./deleteWorkflow";

export interface WorkflowsContext extends CreationContext, DeletionContext {
  /** The memory of the shapes of this document (see `Shapes`); completed after each write. */
  shapes: Map<string, string> & Shapes;
}

export interface WorkflowsOutcome {
  /** The workflow that has just been created. */
  created?: string;
}

/**
 * Like `runOperation`: inputs and confirmations, then a single `WorkspaceEdit`
 * computed on the current text. `workflows.xml` is never saved. Only the files of
 * a created or deleted workflow are written to disk at once.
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
    if (request.type === "deleteWorkflow") {
      await deleteWorkflow(document, request.workflowId, context);
      return {};
    }
    const operation = await complete(before, request, context);
    if (!operation) {
      return {};
    }

    // The XML may have changed during the inputs: everything is recomputed on the current text.
    const { parsed, tool } = read(document);
    if (workflowsImpact(tool, operation) !== workflowsImpact(before.tool, operation)) {
      throw new OperationError("The XML changed during the confirmation. Try again.");
    }
    const { edits, shape } = planWorkflowsOperation(parsed, tool, operation, shapes);
    if (edits.length > 0) {
      await applyToDocument(document, edits);
      if (shape) {
        shapes.set(shape.after, shape.before);
      }
    }
  } catch (error) {
    reportFailure(error, prompts, "the workflows");
  }
  return {};
}

function read(document: vscode.TextDocument) {
  const parsed = parseXml(document.getText());
  return { parsed, tool: buildWorkflowTool(parsed) };
}

/** Asks for what the request is missing. `undefined`: the user gives up. */
async function complete(
  { parsed, tool }: ReturnType<typeof read>,
  request: Exclude<WorkflowsRequest, { type: "createWorkflow" | "deleteWorkflow" }>,
  context: WorkflowsContext,
): Promise<WorkflowsOperation | undefined> {
  const { prompts } = context;
  /** Those the file refers to, and those that have a `definition.xml`. */
  const known = async () => [
    ...new Set([
      ...citedWorkflows(buildWorkflowsView(parsed, tool)),
      ...allDefinitions(await context.definitions()).map(({ folder }) => folder),
    ]),
  ];

  switch (request.type) {
    case "moveType": {
      const { typeId } = typeAt(tool, request.key);
      const chosen = await askWorkflow(prompts, `Workflow of type “${typeId}”`, await known(), request.from);
      return chosen && { type: "assignType", key: request.key, from: request.from, to: chosen.id };
    }
    case "addType": {
      const typeId = await prompts.input("New content type (type_id)", "", (value) =>
        typeIdError(tool, value),
      );
      if (typeId === undefined) {
        return undefined;
      }
      if (request.workflowId !== undefined) {
        return { type: "addType", typeId, workflowId: request.workflowId };
      }
      const chosen = await askWorkflow(prompts, `Workflow of type “${typeId}”`, await known(), undefined);
      return chosen && { type: "addType", typeId, workflowId: chosen.id };
    }
    case "removeType": {
      const confirmed = await prompts.confirm(
        `Delete type “${typeAt(tool, request.key).typeId}” from <bindings>?`,
        workflowsImpact(tool, request)!,
        "Delete",
      );
      return confirmed ? request : undefined;
    }
    default:
      return request;
  }
}

/**
 * One of the known workflows, a typed id, or “No workflow” (`id` is then
 * `null`). `current`, today's one, is not offered: `undefined` for a new type.
 */
async function askWorkflow(
  prompts: Prompts,
  title: string,
  known: string[],
  current: string | null | undefined,
): Promise<{ id: string | null } | undefined> {
  const typed = Symbol("other");
  const chosen = await prompts.pick<{ id: string | null | typeof typed }>(title, [
    ...known
      .filter((id) => id !== current)
      .sort((a, b) => a.localeCompare(b))
      .map((id) => ({ label: id, value: { id } })),
    { label: "$(edit) Other id…", value: { id: typed } },
    ...(current === null ? [] : [{ label: "$(circle-slash) No workflow", value: { id: null } }]),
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
