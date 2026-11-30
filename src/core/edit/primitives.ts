import { assertXmlCharacters, escapeAttribute, escapeText, normalizeLineEndings } from "../xml/entities";
import { type Token, tokenize } from "../xml/tokenizer";
import {
  attributeValue,
  type Element,
  findAttribute,
  lineStartOf,
  mostFrequent,
  parseXml,
  startsItsLine,
  textContent,
  usualIndent,
  type XmlDocument,
} from "../xml/tree";

/** Remplace `[start, end)` par `newText`. Les offsets portent sur le texte d'origine. */
export interface TextEdit {
  start: number;
  end: number;
  newText: string;
}

/**
 * Applique des modifications calculées sur le même texte. Les insertions faites
 * au même point gardent l'ordre du tableau.
 */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  // Le tri est stable.
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let result = "";
  let position = 0;
  for (const { start, end, newText } of sorted) {
    if (start < position || end < start || end > text.length) {
      throw new Error("Modifications qui se chevauchent ou sortent du texte.");
    }
    result += text.slice(position, start) + newText;
    position = end;
  }
  return result + text.slice(position);
}

/**
 * Fusionne les modifications qui se touchent. Aucune ambiguïté ne reste alors
 * sur leur ordre quand VS Code les applique dans un `WorkspaceEdit`.
 */
export function coalesce(edits: readonly TextEdit[]): TextEdit[] {
  const result: TextEdit[] = [];
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = result.at(-1);
    if (previous && previous.end === edit.start) {
      previous.end = edit.end;
      previous.newText += edit.newText;
    } else {
      result.push({ ...edit });
    }
  }
  return result;
}

/**
 * Remplacement unique qui transforme `before` en `after`. Ses bornes ne coupent
 * ni un `\r\n` (VS Code déplacerait la position) ni une paire de substitution.
 */
export function diffEdit(before: string, after: string): TextEdit[] {
  if (before === after) {
    return [];
  }
  const splits = (text: string, at: number) =>
    (text[at - 1] === "\r" && text[at] === "\n") || /^[\uDC00-\uDFFF]/.test(text.charAt(at));
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) {
    prefix++;
  }
  while (prefix > 0 && (splits(before, prefix) || splits(after, prefix))) {
    prefix--;
  }
  let suffix = 0;
  while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
    suffix++;
  }
  while (suffix > 0 && (splits(before, before.length - suffix) || splits(after, after.length - suffix))) {
    suffix--;
  }
  return [{ start: prefix, end: before.length - suffix, newText: after.slice(prefix, after.length - suffix) }];
}

/** Fin du dernier attribut, ou du nom : là où l'on peut compléter la balise ouvrante. */
function endOfTagContent(element: Element): number {
  return element.attrs.at(-1)?.range.end ?? element.openTag.start + 1 + element.name.length;
}

/** Écrit un attribut. Ne remplace que sa valeur, ou l'ajoute après le dernier attribut. */
export function setAttr(element: Element, name: string, value: string): TextEdit[] {
  assertXmlCharacters(value);
  if (attributeValue(element, name) === value) {
    return [];
  }
  const attribute = findAttribute(element, name);
  if (attribute) {
    return [{ ...attribute.valueRange, newText: escapeAttribute(value, attribute.quote) }];
  }
  if (!/^[A-Za-z_:][\w.\-:]*$/.test(name)) {
    throw new Error(`Nom d'attribut invalide : « ${name} ».`);
  }
  const quote = element.attrs.at(-1)?.quote ?? '"';
  const position = endOfTagContent(element);
  return [{ start: position, end: position, newText: ` ${name}=${quote}${escapeAttribute(value, quote)}${quote}` }];
}

/**
 * Écrit le texte d'un élément sans enfants. Les blancs autour de la valeur ne
 * comptent pas : ceux du fichier sont conservés.
 */
export function setText(document: XmlDocument, element: Element, value: string): TextEdit[] {
  assertXmlCharacters(value);
  if (element.children.length > 0) {
    throw new Error(`<${element.name}> contient des éléments : son texte ne peut pas être remplacé.`);
  }
  const wanted = normalizeLineEndings(value).trim();
  const written = (content: string) => content.replace(/\n/g, document.eol);

  if (!element.closeTag) {
    if (wanted === "") {
      return [];
    }
    const newText = `>${written(escapeText(wanted))}</${element.name}>`;
    return [{ start: endOfTagContent(element), end: element.openTag.end, newText }];
  }

  const content = { start: element.openTag.end, end: element.closeTag.start };
  let covered = content.start;
  for (const range of element.textRanges) {
    if (range.start !== covered) {
      break;
    }
    covered = range.end;
  }
  if (covered !== content.end) {
    throw new Error(`<${element.name}> contient un commentaire, qui serait perdu.`);
  }
  if (textContent(document, element).trim() === wanted) {
    return [];
  }

  const slice = ({ start, end }: { start: number; end: number }) => document.text.slice(start, end);
  const isBlank = (text: string) => /^[ \t\r\n]*$/.test(text);
  if (isBlank(slice(content))) {
    return [{ ...content, newText: written(escapeText(wanted)) }];
  }

  /** Remplace `[start, end)` sans toucher aux blancs qui l'entourent. */
  const replaceCore = (start: number, end: number, newText: string): TextEdit[] => {
    const raw = document.text.slice(start, end);
    if (isBlank(raw)) {
      return [{ start, end, newText }];
    }
    const leading = /^[ \t\r\n]*/.exec(raw)![0].length;
    const trailing = /[ \t\r\n]*$/.exec(raw)![0].length;
    return [{ start: start + leading, end: end - trailing, newText }];
  };

  const sections = element.textRanges.filter((range) => slice(range).startsWith("<![CDATA["));
  const [section, ...otherSections] = sections;
  const aloneInContent =
    section &&
    otherSections.length === 0 &&
    element.textRanges.every((range) => range === section || isBlank(slice(range)));
  if (aloneInContent && !wanted.includes("]]>")) {
    return replaceCore(section.start + "<![CDATA[".length, section.end - "]]>".length, written(wanted));
  }
  return replaceCore(content.start, content.end, written(escapeText(wanted)));
}

export type InsertPosition = "first" | "last" | { before: Element } | { after: Element };

/**
 * Insère un fragment (un ou plusieurs éléments) dans `parent`. Le fragment est
 * écrit avec des `\n` et une première ligne sans indentation ; il prend
 * l'indentation des voisins et la fin de ligne du fichier.
 */
export function insertChild(
  document: XmlDocument,
  parent: Element,
  xml: string,
  position: InsertPosition = "last",
): TextEdit[] {
  const fragment = normalizeLineEndings(xml).trim();
  // Lève une `XmlError` si le fragment est mal formé.
  const first = parseXml(`<_>${fragment}</_>`).root.children[0];
  if (!first) {
    throw new Error("Le fragment à insérer ne contient aucun élément.");
  }

  let sibling: Element | undefined;
  let index: number;
  if (position === "first" || position === "last") {
    index = position === "first" ? 0 : parent.children.length;
  } else {
    sibling = "before" in position ? position.before : position.after;
    const found = parent.children.indexOf(sibling);
    if (found === -1) {
      throw new Error(`<${sibling.name}> n'est pas un enfant de <${parent.name}>.`);
    }
    index = "before" in position ? found : found + 1;
  }

  const { eol, text } = document;
  const indent = indentForChild(document, parent, first.name, index);
  const body = indent + reindent(fragment, "", indent, eol);
  const insert = (offset: number, newText: string): TextEdit[] => [{ start: offset, end: offset, newText }];

  if (!parent.closeTag) {
    const newText = `>${eol}${body}${eol}${parent.lineIndent}</${parent.name}>`;
    return [{ start: endOfTagContent(parent), end: parent.openTag.end, newText }];
  }

  const inner = text.slice(parent.openTag.end, parent.closeTag.start);
  if (parent.children.length === 0) {
    const hasText = parent.textRanges.some(({ start, end }) => /[^ \t\r\n]/.test(text.slice(start, end)));
    if (hasText) {
      throw new Error(`<${parent.name}> contient du texte : impossible d'y insérer un élément.`);
    }
    // `<x></x>`, sur une seule ligne.
    if (/^[ \t]*$/.test(inner)) {
      const newText = `${eol}${body}${eol}${parent.lineIndent}`;
      return [{ start: parent.openTag.end, end: parent.closeTag.start, newText }];
    }
  }

  if (sibling && position !== "first" && position !== "last") {
    if ("before" in position) {
      return startsItsLine(text, sibling.start)
        ? insert(lineStartOf(text, sibling.start), body + eol)
        : insert(sibling.start, eol + body + eol + indent);
    }
    // Un commentaire qui termine la même ligne reste avec le frère.
    const trailing = /(?:[ \t]*<!--(?:(?!-->)[^\r\n])*-->)*[ \t]*(?=\r?\n|$)/y;
    trailing.lastIndex = sibling.end;
    const match = trailing.exec(text);
    return match
      ? insert(sibling.end + match[0].length, eol + body)
      : insert(sibling.end, eol + body + eol + indent);
  }

  if (position === "first") {
    const restOfLine = /[ \t]*(?=\r?\n)/y;
    restOfLine.lastIndex = parent.openTag.end;
    return restOfLine.test(text)
      ? insert(parent.openTag.end, eol + body)
      : insert(parent.openTag.end, eol + body + eol + indent);
  }

  return startsItsLine(text, parent.closeTag.start)
    ? insert(lineStartOf(text, parent.closeTag.start), body + eol)
    : insert(parent.closeTag.start, eol + body + eol + parent.lineIndent);
}

/**
 * Indentation d'un nouvel enfant : la plus fréquente chez les frères de même nom,
 * sinon chez tous les frères. Sans frère, l'écart habituel du fichier.
 */
function indentForChild(document: XmlDocument, parent: Element, name: string, index: number): string {
  const usual = parent.lineIndent + usualIndent(document, parent.name, name);
  const aligned = parent.children
    // À distance égale, le frère qui précède l'emporte.
    .map((child, at) => ({ child, distance: at < index ? index - at - 1 : at - index + 0.5 }))
    .filter(({ child }) => startsItsLine(document.text, child.start));
  const sameName = aligned.filter(({ child }) => child.name === name);
  const pool = sameName.length > 0 ? sameName : aligned;

  const counts = new Map<string, number>();
  for (const { child } of pool) {
    counts.set(child.lineIndent, (counts.get(child.lineIndent) ?? 0) + 1);
  }
  const candidates = mostFrequent(counts);
  if (candidates.length === 0 || candidates.includes(usual)) {
    return usual;
  }
  const nearest = pool
    .filter(({ child }) => candidates.includes(child.lineIndent))
    .reduce((best, current) => (current.distance < best.distance ? current : best));
  return nearest.child.lineIndent;
}

/**
 * Remplace l'indentation de base `from` par `to` dans la mise en forme d'un
 * fragment : entre les balises et entre les attributs. Les textes, commentaires,
 * blocs CDATA et valeurs d'attributs gardent leur contenu ; seules leurs fins de
 * ligne prennent la forme `eol`.
 */
export function reindent(fragment: string, from: string, to: string, eol: string): string {
  const tokens = tokenize(fragment);
  // Les lignes vides restent vides.
  const shift = (layout: string) =>
    layout.replace(/\n([ \t]*)(?![ \t\r\n])/g, (_, indent: string) => {
      return "\n" + to + (indent.startsWith(from) ? indent.slice(from.length) : "");
    });
  const isCdata = (token: Token | undefined) => token?.type === "cdata";

  const result = tokens.map((token, at) => {
    const raw = fragment.slice(token.start, token.end);
    if (token.type === "text") {
      const isLayout = /^[ \t\r\n]*$/.test(raw) && !isCdata(tokens[at - 1]) && !isCdata(tokens[at + 1]);
      // Le caractère ajouté représente la balise qui suit le dernier retour à la ligne.
      return isLayout ? shift(raw + "<").slice(0, -1) : raw;
    }
    if (token.type === "startTag" || token.type === "emptyTag") {
      let rewritten = "";
      let position = token.start;
      for (const { valueRange } of token.attrs) {
        rewritten += shift(fragment.slice(position, valueRange.start)) + fragment.slice(valueRange.start, valueRange.end);
        position = valueRange.end;
      }
      return rewritten + shift(fragment.slice(position, token.end));
    }
    return raw;
  });
  return result.join("").replace(/\r?\n/g, eol);
}

/** Supprime un élément, avec ses lignes entières s'il y est seul. */
export function removeElement(document: XmlDocument, element: Element): TextEdit[] {
  const { text, root } = document;
  if (element === root) {
    throw new Error("L'élément racine ne peut pas être supprimé.");
  }
  const restOfLine = /[ \t]*(?:\r?\n|$)/y;
  restOfLine.lastIndex = element.end;
  const match = restOfLine.exec(text);
  return match && startsItsLine(text, element.start)
    ? [{ start: lineStartOf(text, element.start), end: element.end + match[0].length, newText: "" }]
    : [{ start: element.start, end: element.end, newText: "" }];
}
