import { XmlError } from "../xml/errors";
import { attributeValue, type Element, type XmlDocument } from "../xml/tree";
import { Children } from "./dcworkflow";

// Model of `workflows.xml`, written like the file: lists keep order and
// duplicates. Nothing is interpreted of what Plone will do with it on import.

export interface Declaration {
  name: string;
  metaType: string;
  source: Element;
}

export interface BoundWorkflow {
  workflowId: string;
  source: Element;
}

/** The content of `<default>` or of a `<type>`. */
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
  /** The first `<bindings>`: another one stays in `raw`. */
  bindings: Element | null;
  defaultChain: Chain | null;
  types: TypeBinding[];
  /** Unmanaged elements of the root and of `<bindings>`. */
  raw: Element[];
  source: Element;
}

const attribute = (element: Element, name: string) => attributeValue(element, name) ?? "";

export function buildWorkflowTool(document: XmlDocument): WorkflowTool {
  const source = document.root;
  if (source.name !== "object") {
    throw new XmlError(document.text, source.start, `The root element is <${source.name}>, expected <object>.`);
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
