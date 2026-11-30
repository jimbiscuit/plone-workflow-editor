import type { Chain, WorkflowTool } from "../model/workflows";
import { uniqueKeys } from "../view/keys";
import type { ChainView, WorkflowsView } from "../view/workflowsView";
import { attributeValue, type XmlDocument } from "../xml/tree";
import { canonical } from "./canonical";
import type { WorkflowsDiff } from "./types";

/** Une version de `workflows.xml`. La vue est celle de `buildWorkflowsView`. */
export interface ToolSide {
  document: XmlDocument;
  tool: WorkflowTool;
  view: WorkflowsView;
}

/** Les workflows dans l'ordre, qui compte ; le reste sans mise en forme. */
const chainSignature = (document: XmlDocument, chain: Chain): string =>
  JSON.stringify([
    chain.workflows.map(({ workflowId }) => workflowId),
    chain.source.attrs
      .filter(({ name }) => !(chain.source.name === "type" && name === "type_id"))
      .map(({ name }) => [name, attributeValue(chain.source, name)])
      .sort(),
    chain.raw.map((element) => canonical(document, element)).sort(),
  ]);

const chainOf = ({ workflows, attributes }: ChainView): ChainView => ({ workflows, attributes });

/** Les déclarations, par clé, avec leur `meta_type`. */
function declarations({ tool }: ToolSide): Map<string, string> {
  const keys = uniqueKeys(tool.declarations.map(({ name }) => name));
  return new Map(tool.declarations.map(({ metaType }, index) => [keys[index]!, metaType]));
}

/**
 * Ce qui a changé depuis `base` (`null` : le fichier n'y était pas), ou `null` si
 * rien n'a changé.
 */
export function diffWorkflowsTool(base: ToolSide | null, current: ToolSide): WorkflowsDiff | null {
  const result: WorkflowsDiff = {
    declarations: {},
    deletedDeclarations: [],
    types: {},
    deletedTypes: [],
    defaultChain: null,
  };

  const oldDeclarations = base ? declarations(base) : new Map<string, string>();
  const newDeclarations = declarations(current);
  for (const [name, metaType] of newDeclarations) {
    const old = oldDeclarations.get(name);
    if (old !== metaType) {
      result.declarations[name] = old === undefined ? "added" : "modified";
    }
  }
  result.deletedDeclarations = [...oldDeclarations.keys()].filter((name) => !newDeclarations.has(name));

  // `buildWorkflowsView` garde l'ordre du modèle.
  const typesOf = (side: ToolSide) =>
    new Map(side.view.types.map((view, index) => [view.key, { view, model: side.tool.types[index]! }]));
  const oldTypes = base ? typesOf(base) : new Map<string, never>();
  const newTypes = typesOf(current);
  for (const [key, { model }] of newTypes) {
    const old = oldTypes.get(key);
    if (!old) {
      result.types[key] = { kind: "added", before: null };
    } else if (chainSignature(base!.document, old.model) !== chainSignature(current.document, model)) {
      result.types[key] = { kind: "modified", before: chainOf(old.view) };
    }
  }
  result.deletedTypes = [...oldTypes].filter(([key]) => !newTypes.has(key)).map(([, { view }]) => view);

  const oldDefault = base?.tool.defaultChain ?? null;
  const newDefault = current.tool.defaultChain;
  const before = base?.view.defaultChain ?? null;
  if (!oldDefault) {
    result.defaultChain = newDefault && { kind: "added", before: null };
  } else if (!newDefault) {
    result.defaultChain = { kind: "deleted", before };
  } else if (chainSignature(base!.document, oldDefault) !== chainSignature(current.document, newDefault)) {
    result.defaultChain = { kind: "modified", before };
  }

  const changed =
    result.defaultChain !== null ||
    result.deletedDeclarations.length > 0 ||
    result.deletedTypes.length > 0 ||
    Object.keys(result.declarations).length > 0 ||
    Object.keys(result.types).length > 0;
  return changed ? result : null;
}
