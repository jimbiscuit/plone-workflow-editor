// Les éditions de `workflows.xml` : le workflow d'un type ou de `<default>`, les
// `<type>` eux-mêmes et les déclarations. Un `portal_type` n'a qu'un workflow.
// Rien n'est réécrit ni déplacé : seules les plages visées changent.

import { buildWorkflowTool, type Chain, type TypeBinding, type WorkflowTool } from "../model/workflows";
import { extraAttributes, typeKeys } from "../view/workflowsView";
import { assertXmlCharacters, escapeAttribute, FORBIDDEN_CHARACTER } from "../xml/entities";
import { type Element, mostFrequent, parseXml, usualIndent, walk, type XmlDocument } from "../xml/tree";
import { applyEdits, coalesce, diffEdit, insertChild, removeElement, setAttr, type TextEdit } from "./primitives";
import { fail, gone, keepComments, list } from "./shared";

/**
 * `from` est le workflow attendu (`null` : aucun). Si le XML a changé
 * entre-temps, l'opération est refusée au lieu de défaire l'autre changement.
 */
export type WorkflowsOperation =
  /** `to: null` : le type reste, sans workflow. */
  | { type: "assignType"; key: string; from: string | null; to: string | null }
  /** `to: null` : retire `<default>`. */
  | { type: "setDefault"; from: string | null; to: string | null }
  | { type: "addType"; typeId: string; workflowId: string | null }
  | { type: "removeType"; key: string }
  | { type: "declareWorkflow"; workflowId: string };

/**
 * La forme des `<type>` avant un ajout ou un retrait de `<bound-workflow>` :
 * texte obtenu → texte d'origine. Au changement inverse, on repart de celui-ci,
 * et un aller-retour ne laisse aucun diff (`/>` ou ` />`, `<type/>`…).
 */
export type Shapes = ReadonlyMap<string, string>;

export interface WorkflowsPlan {
  edits: TextEdit[];
  /** À mémoriser dans les `Shapes` une fois les modifications appliquées. */
  shape?: { before: string; after: string };
}

export function typeIdError(tool: WorkflowTool, typeId: string): string | undefined {
  if (typeId === "" || typeId !== typeId.trim()) {
    return "Type de contenu : ni vide, ni entouré d'espaces.";
  }
  if (/[\t\r\n]/.test(typeId) || FORBIDDEN_CHARACTER.test(typeId)) {
    return "Type de contenu : caractère interdit.";
  }
  return tool.types.some((type) => type.typeId === typeId) ? `Le type « ${typeId} » existe déjà.` : undefined;
}

/** Un identifiant saisi. Il nomme aussi un dossier. */
export function workflowIdError(id: string): string | undefined {
  return /^[\w.\-]+$/.test(id) && id !== "." && id !== ".."
    ? undefined
    : "Identifiant : lettres sans accent, chiffres, « _ », « . » et « - » seulement.";
}

export function declarationError(tool: WorkflowTool, id: string): string | undefined {
  return (
    workflowIdError(id) ??
    (tool.declarations.some(({ name }) => name === id) ? `« ${id} » est déjà déclaré.` : undefined)
  );
}

/** Un workflow que le fichier cite déjà est accepté tel qu'il y est écrit. */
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
  chain.workflows.length > 0 ? `Workflow : ${list(boundIds(chain))}.` : "Aucun workflow lié.";

/** Texte de la confirmation à demander, ou `null` s'il n'en faut pas. */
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
    // Filet de sécurité : un résultat illisible ne doit jamais atteindre le document.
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
  }
}

function check(error: string | undefined): void {
  if (error) {
    fail(error);
  }
}

/**
 * Le seul `<bound-workflow>` d'une chaîne modifiable, s'il est bien celui
 * attendu. L'effet des autres attributs n'est pas connu : on n'y touche pas.
 */
function single(document: XmlDocument, chain: Chain, from: string | null): Element | undefined {
  const name = `<${chain.source.name}>`;
  const attributes = extraAttributes(document, chain);
  if (attributes.length > 0) {
    fail(`${name} porte ${list(attributes)} : son workflow se modifie dans le XML.`);
  }
  if (chain.workflows.length > 1) {
    fail(`${name} a plusieurs workflows : corrigez-le dans le XML.`);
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

  // Un `<bound-workflow>` apparaît ou disparaît : la forme du `<type>` change.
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
  // Toutes les modifications portent sur l'intérieur du `<type>`.
  const after = applyEdits(
    current,
    edits.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start })),
  );
  return { edits, shape: { before: current, after } };
}

/** Le texte mémorisé d'un `<type>`, avec le workflow voulu ; `undefined` s'il ne convient pas. */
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
 * Un élément vide, écrit comme le sont le plus souvent ceux de même nom dans le
 * fichier : guillemets, et fermeture `/>` ou ` />`.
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
  /** En cas d'égalité, ou sans exemple : la forme habituelle. */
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

/** `openTag`, le fragment indenté du pas habituel du fichier, puis `</name>`. */
function wrap(document: XmlDocument, name: string, openTag: string, child: string, childName: string): string {
  const step = usualIndent(document, name, childName);
  return `${openTag}\n${child.replace(/^/gm, step)}\n</${name}>`;
}

/** Insère dans `<bindings>`, en le créant s'il manque. */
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

/** Après la dernière déclaration, donc dans la même section de code qu'elle. */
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
