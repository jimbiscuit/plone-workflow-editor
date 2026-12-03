import type { Chain, WorkflowTool } from "../model/workflows";
import type { XmlDocument } from "../xml/tree";
import { uniqueKeys } from "./keys";

export interface ChainView {
  workflows: string[];
  /**
   * Attributes that are not interpreted (`remove`, `default_chain`…), as written.
   * The workflow can then only be changed in the XML.
   */
  attributes: string[];
}

export interface TypeView extends ChainView {
  /** `type_id`, then `type_id#2`… for the following ones. */
  key: string;
  typeId: string;
  /** Another `<type>` has the same `type_id`: all of them are marked. */
  duplicate: boolean;
}

export interface WorkflowsView {
  /** The `<object>` elements declared at the top of the file, in their order. */
  declared: string[];
  /** `null` without `<default>`. */
  defaultChain: ChainView | null;
  types: TypeView[];
}

/** Type keys, in file order. */
export const typeKeys = (tool: WorkflowTool): string[] => uniqueKeys(tool.types.map(({ typeId }) => typeId));

/** The attributes of a `<type>` or of a `<default>` whose effect is unknown. */
export function extraAttributes(document: XmlDocument, chain: Chain): string[] {
  return chain.source.attrs
    .filter(({ name }) => !(chain.source.name === "type" && name === "type_id"))
    .map(({ range }) => document.text.slice(range.start, range.end));
}

/** What the webview displays, without the model's `source` fields. */
export function buildWorkflowsView(document: XmlDocument, tool: WorkflowTool): WorkflowsView {
  const chainView = (chain: Chain): ChainView => ({
    workflows: chain.workflows.map(({ workflowId }) => workflowId),
    attributes: extraAttributes(document, chain),
  });
  const keys = typeKeys(tool);
  const counts = new Map<string, number>();
  for (const { typeId } of tool.types) {
    counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
  }
  return {
    declared: tool.declarations.map(({ name }) => name),
    defaultChain: tool.defaultChain && chainView(tool.defaultChain),
    types: tool.types.map((type, at) => ({
      key: keys[at]!,
      typeId: type.typeId,
      duplicate: counts.get(type.typeId)! > 1,
      ...chainView(type),
    })),
  };
}

/** The workflow ids the file refers to, declared then bound, each one once. */
export function citedWorkflows(view: WorkflowsView): string[] {
  const chains = [...(view.defaultChain ? [view.defaultChain] : []), ...view.types];
  return [...new Set([...view.declared, ...chains.flatMap(({ workflows }) => workflows)])].filter(Boolean);
}

export interface WorkflowGroup {
  workflowId: string;
  declared: boolean;
  /** In file order. */
  types: TypeView[];
}

/** The types sorted by workflow. The file itself keeps its order. */
export interface WorkflowGroups {
  /** One per referenced workflow, even without a type, in alphabetical order. */
  workflows: WorkflowGroup[];
  /** The types without `<bound-workflow>`. */
  unbound: TypeView[];
  /** The types that have several, whereas a `portal_type` has only one workflow. */
  several: TypeView[];
  /** The workflow of `<default>`, when it designates exactly one. */
  defaultWorkflow: string | null;
}

export function groupByWorkflow(view: WorkflowsView): WorkflowGroups {
  const single = view.types.filter(({ workflows }) => workflows.length === 1);
  const ids = new Set([...citedWorkflows(view), ...single.map(({ workflows }) => workflows[0]!)]);
  // A workflow referenced only by types with several workflows also has its block.
  return {
    workflows: [...ids]
      .sort((a, b) => a.localeCompare(b))
      .map((workflowId) => ({
        workflowId,
        declared: view.declared.includes(workflowId),
        types: single.filter(({ workflows }) => workflows[0] === workflowId),
      })),
    unbound: view.types.filter(({ workflows }) => workflows.length === 0),
    several: view.types.filter(({ workflows }) => workflows.length > 1),
    defaultWorkflow: view.defaultChain?.workflows.length === 1 ? view.defaultChain.workflows[0]! : null,
  };
}
