import type { Chain, WorkflowTool } from "../model/workflows";
import type { XmlDocument } from "../xml/tree";
import { uniqueKeys } from "./keys";

export interface ChainView {
  workflows: string[];
  /**
   * Attributs qui ne sont pas interprétés (`remove`, `default_chain`…), tels
   * qu'écrits. Le workflow ne se change alors que dans le XML.
   */
  attributes: string[];
}

export interface TypeView extends ChainView {
  /** `type_id`, puis `type_id#2`… pour les suivants. */
  key: string;
  typeId: string;
  /** Un autre `<type>` a le même `type_id` : tous sont marqués. */
  duplicate: boolean;
}

export interface WorkflowsView {
  /** Les `<object>` déclarés en tête du fichier, dans leur ordre. */
  declared: string[];
  /** `null` sans `<default>`. */
  defaultChain: ChainView | null;
  types: TypeView[];
}

/** Clés des types, dans l'ordre du fichier. */
export const typeKeys = (tool: WorkflowTool): string[] => uniqueKeys(tool.types.map(({ typeId }) => typeId));

/** Les attributs d'un `<type>` ou d'un `<default>` dont l'effet n'est pas connu. */
export function extraAttributes(document: XmlDocument, chain: Chain): string[] {
  return chain.source.attrs
    .filter(({ name }) => !(chain.source.name === "type" && name === "type_id"))
    .map(({ range }) => document.text.slice(range.start, range.end));
}

/** Ce que la webview affiche, sans les `source` du modèle. */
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

/** Les identifiants de workflow que le fichier cite, déclarés puis liés, chacun une fois. */
export function citedWorkflows(view: WorkflowsView): string[] {
  const chains = [...(view.defaultChain ? [view.defaultChain] : []), ...view.types];
  return [...new Set([...view.declared, ...chains.flatMap(({ workflows }) => workflows)])].filter(Boolean);
}

export interface WorkflowGroup {
  workflowId: string;
  declared: boolean;
  /** Dans l'ordre du fichier. */
  types: TypeView[];
}

/** Les types classés par workflow. Le fichier, lui, garde son ordre. */
export interface WorkflowGroups {
  /** Un par workflow cité, même sans type, par ordre alphabétique. */
  workflows: WorkflowGroup[];
  /** Les types sans `<bound-workflow>`. */
  unbound: TypeView[];
  /** Les types qui en ont plusieurs, alors qu'un `portal_type` n'a qu'un workflow. */
  several: TypeView[];
  /** Le workflow de `<default>`, quand il en désigne un seul. */
  defaultWorkflow: string | null;
}

export function groupByWorkflow(view: WorkflowsView): WorkflowGroups {
  const single = view.types.filter(({ workflows }) => workflows.length === 1);
  const ids = new Set([...citedWorkflows(view), ...single.map(({ workflows }) => workflows[0]!)]);
  // Un workflow cité par les seuls types à plusieurs workflows a aussi son bloc.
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
