import { XmlError } from "../xml/errors";
import { attributeValue, type Element, type XmlDocument } from "../xml/tree";
import { Children } from "./dcworkflow";

// Modèle de `workflows.xml`, écrit comme le fichier : les listes gardent l'ordre
// et les doublons. Rien n'est interprété de ce que Plone en fera à l'import.

export interface Declaration {
  name: string;
  metaType: string;
  source: Element;
}

export interface BoundWorkflow {
  workflowId: string;
  source: Element;
}

/** Le contenu de `<default>` ou d'un `<type>`. */
export interface Chain {
  workflows: BoundWorkflow[];
  raw: Element[];
  source: Element;
}

export interface TypeBinding extends Chain {
  typeId: string;
}

export interface WorkflowTool {
  declarations: Declaration[];
  /** Le premier `<bindings>` : un autre reste dans `raw`. */
  bindings: Element | null;
  defaultChain: Chain | null;
  types: TypeBinding[];
  /** Éléments non gérés de la racine et de `<bindings>`. */
  raw: Element[];
  source: Element;
}

const attribute = (element: Element, name: string) => attributeValue(element, name) ?? "";

export function buildWorkflowTool(document: XmlDocument): WorkflowTool {
  const source = document.root;
  if (source.name !== "object") {
    throw new XmlError(document.text, source.start, `L'élément racine est <${source.name}>, <object> attendu.`);
  }
  const root = new Children(source);
  const declarations = root.all("object").map((element) => ({
    name: attribute(element, "name"),
    metaType: attribute(element, "meta_type"),
    source: element,
  }));
  const bindings = root.first("bindings") ?? null;
  const bound = bindings && new Children(bindings);
  const fallback = bound?.first("default");
  const types = (bound?.all("type") ?? []).map((element) => ({
    typeId: attribute(element, "type_id"),
    ...chain(element),
  }));
  return {
    declarations,
    bindings,
    defaultChain: fallback ? chain(fallback) : null,
    types,
    raw: [...root.rest(), ...(bound?.rest() ?? [])],
    source,
  };
}

function chain(source: Element): Chain {
  const children = new Children(source);
  const workflows = children
    .all("bound-workflow")
    .map((element) => ({ workflowId: attribute(element, "workflow_id"), source: element }));
  return { workflows, raw: children.rest(), source };
}
