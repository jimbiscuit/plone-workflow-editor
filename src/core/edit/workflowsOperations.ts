// Edits of `workflows.xml`: the workflow of a type or of `<default>`, the `<type>`
// elements themselves and the declarations. A `portal_type` has only one workflow.
// Nothing is rewritten or moved: only the targeted ranges change.

import { buildWorkflowTool, type Chain, type TypeBinding, type WorkflowTool } from "../model/workflows";
import { extraAttributes, typeKeys } from "../view/workflowsView";
import { assertXmlCharacters, escapeAttribute, FORBIDDEN_CHARACTER } from "../xml/entities";
import { type Element, mostFrequent, parseXml, usualIndent, walk, type XmlDocument } from "../xml/tree";
import { applyEdits, coalesce, diffEdit, insertChild, removeElement, setAttr, type TextEdit } from "./primitives";
import { fail, gone, keepComments, list } from "./shared";

/**
 * `from` is the expected workflow (`null`: none). If the XML changed in the
 * meantime, the operation is refused instead of undoing the other change.
 */
export type WorkflowsOperation =
  /** `to: null`: the type stays, without a workflow. */
  | { type: "assignType"; key: string; from: string | null; to: string | null }
  /** `to: null`: removes `<default>`. */
  | { type: "setDefault"; from: string | null; to: string | null }
  | { type: "addType"; typeId: string; workflowId: string | null }
  | { type: "removeType"; key: string }
  | { type: "declareWorkflow"; workflowId: string }
  /** Removes the declarations. Refused while a type or `<default>` uses the workflow. */
  | { type: "deleteWorkflow"; workflowId: string };

/**
 * The shape of `<type>` elements before a `<bound-workflow>` is added or removed:
 * resulting text → original text. On the reverse change, we start again from it,
 * and a round trip leaves no diff (`/>` or ` />`, `<type/>`…).
 */
export type Shapes = ReadonlyMap<string, string>;

export interface WorkflowsPlan {
  edits: TextEdit[];
  /** To be recorded in the `Shapes` once the edits are applied. */
  shape?: { before: string; after: string };
}

export function typeIdError(tool: WorkflowTool, typeId: string): string | undefined {
  if (typeId === "" || typeId !== typeId.trim()) {
    return "Content type: neither empty nor surrounded by spaces.";
  }
  if (/[\t\r\n]/.test(typeId) || FORBIDDEN_CHARACTER.test(typeId)) {
    return "Content type: forbidden character.";
  }
  return tool.types.some((type) => type.typeId === typeId) ? `Type “${typeId}” already exists.` : undefined;
}

/** A typed id. It also names a folder. */
export function workflowIdError(id: string): string | undefined {
  return /^[\w.\-]+$/.test(id) && id !== "." && id !== ".."
    ? undefined
    : "Id: only unaccented letters, digits, “_”, “.” and “-”.";
}

export function declarationError(tool: WorkflowTool, id: string): string | undefined {
  return (
    workflowIdError(id) ??
    (tool.declarations.some(({ name }) => name === id) ? `“${id}” is already declared.` : undefined)
  );
}

/** A workflow the file already references is accepted as written there. */
function targetError(tool: WorkflowTool, id: string): string | undefined {
  const cited = [...(tool.defaultChain ? [tool.defaultChain] : []), ...tool.types].some((chain) =>
    boundIds(chain).includes(id),
  );
  return id !== "" && (cited || tool.declarations.some(({ name }) => name === id)) ? undefined : workflowIdError(id);
}

export const boundIds = (chain: Chain | null | undefined): string[] =>
  chain?.workflows.map(({ workflowId }) => workflowId) ?? [];

export function typeAt(tool: WorkflowTool, key: string): TypeBinding {
  return tool.types[typeKeys(tool).indexOf(key)] ?? gone();
}

const written = (chain: Chain) =>
  chain.workflows.length > 0 ? `Workflow: ${list(boundIds(chain))}.` : "No bound workflow.";

/** Text of the confirmation to ask for, or `null` if none is needed. */
export function workflowsImpact(tool: WorkflowTool, operation: WorkflowsOperation): string | null {
  return operation.type === "removeType" ? written(typeAt(tool, operation.key)) : null;
}

export function planWorkflowsOperation(
  document: XmlDocument,
  tool: WorkflowTool,
  operation: WorkflowsOperation,
  shapes: Shapes = new Map(),
): WorkflowsPlan {
  const plan = build(document, tool, operation, shapes);
  const edits = coalesce(plan.edits);
  if (edits.length > 0) {
    // Safety net: an unreadable result must never reach the document.
    buildWorkflowTool(parseXml(applyEdits(document.text, edits)));
  }
  return { ...plan, edits };
}

function build(
  document: XmlDocument,
  tool: WorkflowTool,
  operation: WorkflowsOperation,
  shapes: Shapes,
): WorkflowsPlan {
  switch (operation.type) {
    case "assignType":
      return assignType(document, tool, operation, shapes);
    case "setDefault":
      return { edits: setDefault(document, tool, operation.from, operation.to) };
    case "addType":
      return { edits: addType(document, tool, operation.typeId, operation.workflowId) };
    case "removeType": {
      const { source } = typeAt(tool, operation.key);
      keepComments(document, source);
      return { edits: removeElement(document, source) };
    }
    case "declareWorkflow":
      return { edits: declareWorkflow(document, tool, operation.workflowId) };
    case "deleteWorkflow":
      return { edits: deleteWorkflow(document, tool, operation.workflowId) };
  }
}

function check(error: string | undefined): void {
  if (error) {
    fail(error);
  }
}

/**
 * The only `<bound-workflow>` of an editable chain, if it is indeed the expected
 * one. The effect of other attributes is unknown: they are left untouched.
 */
function single(document: XmlDocument, chain: Chain, from: string | null): Element | undefined {
  const name = `<${chain.source.name}>`;
  const attributes = extraAttributes(document, chain);
  if (attributes.length > 0) {
    fail(`${name} has ${list(attributes)}: edit its workflow in the XML.`);
  }
  if (chain.workflows.length > 1) {
    fail(`${name} has several workflows: fix it in the XML.`);
  }
  const [bound] = chain.workflows;
  return (bound?.workflowId ?? null) === from ? bound?.source : gone();
}

function assignType(
  document: XmlDocument,
  tool: WorkflowTool,
  { key, from, to }: Extract<WorkflowsOperation, { type: "assignType" }>,
  shapes: Shapes,
): WorkflowsPlan {
  const type = typeAt(tool, key);
  const bound = single(document, type, from);
  if (to === from) {
    return { edits: [] };
  }
  if (to !== null) {
    check(targetError(tool, to));
  }
  if (bound && to !== null) {
    return { edits: setAttr(bound, "workflow_id", to) };
  }

  // A `<bound-workflow>` appears or disappears: the shape of the `<type>` changes.
  const { start, end } = type.source;
  const current = document.text.slice(start, end);
  const known = shapes.get(current);
  const restored = known === undefined ? undefined : reshape(known, to);
  let edits: TextEdit[];
  if (restored !== undefined) {
    edits = diffEdit(current, restored).map((edit) => ({ ...edit, start: edit.start + start, end: edit.end + start }));
  } else if (bound) {
    keepComments(document, bound);
    edits = removeElement(document, bound);
  } else {
    edits = insertChild(document, type.source, boundXml(document, to!));
  }
  // All edits apply to the inside of the `<type>`.
  const after = applyEdits(
    current,
    edits.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start })),
  );
  return { edits, shape: { before: current, after } };
}

/** The stored text of a `<type>`, with the wanted workflow; `undefined` if it does not fit. */
function reshape(text: string, to: string | null): string | undefined {
  const bound = parseXml(text).root.children.filter(({ name }) => name === "bound-workflow");
  if (bound.length !== (to === null ? 0 : 1)) {
    return undefined;
  }
  return to === null ? text : applyEdits(text, setAttr(bound[0]!, "workflow_id", to));
}

function setDefault(document: XmlDocument, tool: WorkflowTool, from: string | null, to: string | null): TextEdit[] {
  const chain = tool.defaultChain;
  if (!chain) {
    if (from !== null) {
      gone();
    }
    if (to === null) {
      return [];
    }
    check(targetError(tool, to));
    const xml = wrap(document, "default", "<default>", boundXml(document, to), "bound-workflow");
    return insertBinding(document, tool, xml, "default");
  }
  const bound = single(document, chain, from);
  if (to === null) {
    keepComments(document, chain.source);
    return removeElement(document, chain.source);
  }
  check(targetError(tool, to));
  return bound ? setAttr(bound, "workflow_id", to) : insertChild(document, chain.source, boundXml(document, to));
}

/**
 * An empty element, written the way elements of the same name most often are in
 * the file: quotes, and `/>` or ` />` closing.
 */
function emptyElement(document: XmlDocument, name: string, attributes: [string, string][]): string {
  const closings = new Map<string, number>();
  const quotes = new Map<string, number>();
  const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const element of walk(document.root)) {
    if (element.name !== name || element === document.root) {
      continue;
    }
    element.attrs.forEach(({ quote }) => count(quotes, quote));
    if (element.selfClosing) {
      count(closings, /[ \t\r\n]\/>$/.test(document.text.slice(element.start, element.end)) ? " />" : "/>");
    }
  }
  /** In case of a tie, or without an example: the usual form. */
  const preferred = <T extends string>(counts: Map<string, number>, usual: T, other: T): T => {
    const best = mostFrequent(counts);
    return best.length === 1 && best[0] === other ? other : usual;
  };
  const quote = preferred<'"' | "'">(quotes, '"', "'");
  const body = attributes.map(([attribute, value]) => {
    assertXmlCharacters(value);
    return ` ${attribute}=${quote}${escapeAttribute(value, quote)}${quote}`;
  });
  return `<${name}${body.join("")}${preferred(closings, "/>", " />")}`;
}

const boundXml = (document: XmlDocument, workflowId: string) =>
  emptyElement(document, "bound-workflow", [["workflow_id", workflowId]]);

/** `openTag`, the fragment indented by the usual step of the file, then `</name>`. */
function wrap(document: XmlDocument, name: string, openTag: string, child: string, childName: string): string {
  const step = usualIndent(document, name, childName);
  return `${openTag}\n${child.replace(/^/gm, step)}\n</${name}>`;
}

/** Inserts into `<bindings>`, creating it if missing. */
function insertBinding(
  document: XmlDocument,
  tool: WorkflowTool,
  xml: string,
  name: "default" | "type",
): TextEdit[] {
  const { bindings } = tool;
  if (!bindings) {
    return insertChild(document, tool.source, wrap(document, "bindings", "<bindings>", xml, name));
  }
  if (name === "default") {
    return insertChild(document, bindings, xml, "first");
  }
  const previous = tool.types.at(-1)?.source ?? tool.defaultChain?.source;
  return insertChild(document, bindings, xml, previous ? { after: previous } : "last");
}

function addType(document: XmlDocument, tool: WorkflowTool, typeId: string, workflowId: string | null): TextEdit[] {
  check(typeIdError(tool, typeId));
  let xml = emptyElement(document, "type", [["type_id", typeId]]);
  if (workflowId !== null) {
    check(targetError(tool, workflowId));
    const openTag = xml.replace(/[ \t]*\/>$/, ">");
    xml = wrap(document, "type", openTag, boundXml(document, workflowId), "bound-workflow");
  }
  return insertBinding(document, tool, xml, "type");
}

/** After the last declaration, hence in the same code section as it. */
function declareWorkflow(document: XmlDocument, tool: WorkflowTool, workflowId: string): TextEdit[] {
  check(declarationError(tool, workflowId));
  const xml = emptyElement(document, "object", [
    ["name", workflowId],
    ["meta_type", "Workflow"],
  ]);
  const last = tool.declarations.at(-1)?.source;
  const position = last ? { after: last } : tool.bindings ? { before: tool.bindings } : "last";
  return insertChild(document, tool.source, xml, position);
}

/** A type left bound to a removed declaration would designate a missing workflow. */
function deleteWorkflow(document: XmlDocument, tool: WorkflowTool, workflowId: string): TextEdit[] {
  const users = [
    ...(boundIds(tool.defaultChain).includes(workflowId) ? ["<default>"] : []),
    ...tool.types.filter((type) => boundIds(type).includes(workflowId)).map(({ typeId }) => `type ${typeId}`),
  ];
  if (users.length > 0) {
    fail(`“${workflowId}” is still used by ${list(users)}: assign them another workflow first.`);
  }
  const declarations = tool.declarations.filter(({ name }) => name === workflowId);
  if (declarations.length === 0) {
    gone();
  }
  return declarations.flatMap(({ source }) => {
    keepComments(document, source);
    return removeElement(document, source);
  });
}
