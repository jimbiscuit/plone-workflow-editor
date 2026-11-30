import { decodeAttribute, decodeText, normalizeLineEndings } from "./entities";
import { XmlError, lineAt } from "./errors";
import { type Attribute, type Range, type Token, tokenize } from "./tokenizer";

/** Élément de l'arbre. Sans pointeur vers le parent : l'arbre reste sérialisable en JSON. */
export interface Element {
  name: string;
  attrs: Attribute[];
  start: number;
  end: number;
  openTag: Range;
  /** `null` pour une balise auto-fermante. */
  closeTag: Range | null;
  selfClosing: boolean;
  /** Blancs en début de la ligne qui porte la balise ouvrante. */
  lineIndent: string;
  children: Element[];
  /** Textes et blocs CDATA directement contenus, délimiteurs CDATA compris. */
  textRanges: Range[];
}

export interface XmlDocument {
  text: string;
  tokens: Token[];
  root: Element;
  /** Fin de ligne de la première ligne, utilisée pour les insertions. */
  eol: "\n" | "\r\n";
}

export function parseXml(text: string): XmlDocument {
  const tokens = tokenize(text);
  const stack: Element[] = [];
  let root: Element | undefined;

  const fail = (offset: number, message: string): never => {
    throw new XmlError(text, offset, message);
  };

  for (const token of tokens) {
    const parent = stack.at(-1);
    switch (token.type) {
      case "startTag":
      case "emptyTag": {
        const selfClosing = token.type === "emptyTag";
        const element: Element = {
          name: token.name,
          attrs: token.attrs,
          start: token.start,
          end: token.end,
          openTag: { start: token.start, end: token.end },
          closeTag: null,
          selfClosing,
          lineIndent: indentOfLine(text, token.start),
          children: [],
          textRanges: [],
        };
        if (parent) {
          parent.children.push(element);
        } else if (root) {
          fail(token.start, `<${token.name}> : un document XML n'a qu'un seul élément racine.`);
        } else {
          root = element;
        }
        if (!selfClosing) {
          stack.push(element);
        }
        break;
      }
      case "endTag": {
        if (!parent) {
          fail(token.start, `</${token.name}> ne ferme aucune balise.`);
        } else if (parent.name !== token.name) {
          fail(
            token.start,
            `</${token.name}> inattendu : <${parent.name}> (ligne ${lineAt(text, parent.start)}) n'est pas fermé.`,
          );
        } else {
          parent.closeTag = { start: token.start, end: token.end };
          parent.end = token.end;
          stack.pop();
        }
        break;
      }
      case "text":
      case "cdata": {
        const range = { start: token.start, end: token.end };
        if (parent) {
          parent.textRanges.push(range);
        } else if (token.type === "cdata" || /[^ \t\r\n]/.test(text.slice(token.start, token.end))) {
          fail(token.start, "Texte en dehors de l'élément racine.");
        }
        break;
      }
      case "doctype":
        if (root) {
          fail(token.start, "DOCTYPE après le début de l'élément racine.");
        }
        break;
      case "pi":
        if (/^<\?xml[ \t\r\n?]/i.test(text.slice(token.start, token.start + 6))) {
          const first = tokens[0]!.type === "bom" ? 1 : 0;
          if (token.start !== first) {
            fail(token.start, "La déclaration <?xml?> doit être au tout début du fichier.");
          }
        }
        break;
    }
  }

  const unclosed = stack.at(-1);
  if (unclosed) {
    fail(unclosed.start, `<${unclosed.name}> n'est pas fermé.`);
  }
  if (!root) {
    return fail(text.length, "Aucun élément racine.");
  }

  const newline = text.indexOf("\n");
  return { text, tokens, root, eol: text[newline - 1] === "\r" ? "\r\n" : "\n" };
}

/** Début de la ligne qui contient `offset`, après l'éventuel BOM. */
export function lineStartOf(text: string, offset: number): number {
  const start = offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
  return start === 0 && offset > 0 && text.charCodeAt(0) === 0xfeff ? 1 : start;
}

function indentOfLine(text: string, offset: number): string {
  const pattern = /[ \t]*/y;
  pattern.lastIndex = lineStartOf(text, offset);
  return pattern.exec(text)![0];
}

/** Vrai si seuls des blancs précèdent `offset` sur sa ligne. */
export function startsItsLine(text: string, offset: number): boolean {
  return /^[ \t]*$/.test(text.slice(lineStartOf(text, offset), offset));
}

/** Tous les éléments, dans l'ordre du document. */
export function* walk(element: Element): Generator<Element> {
  yield element;
  for (const child of element.children) {
    yield* walk(child);
  }
}

export function findAttribute(element: Element, name: string): Attribute | undefined {
  return element.attrs.find((attribute) => attribute.name === name);
}

/** Valeur décodée d'un attribut, ou `undefined` s'il est absent. */
export function attributeValue(element: Element, name: string): string | undefined {
  const attribute = findAttribute(element, name);
  return attribute && decodeAttribute(attribute.rawValue);
}

/** Texte décodé directement contenu dans l'élément, blancs compris. */
export function textContent(document: XmlDocument, element: Element): string {
  return element.textRanges
    .map(({ start, end }) => {
      const raw = document.text.slice(start, end);
      return raw.startsWith("<![CDATA[") ? normalizeLineEndings(raw.slice(9, -3)) : decodeText(raw);
    })
    .join("");
}

interface IndentStatistics {
  byPair: Map<string, Map<string, number>>;
  byParent: Map<string, Map<string, number>>;
  all: Map<string, number>;
}

const statisticsCache = new WeakMap<XmlDocument, IndentStatistics>();

/**
 * Écart d'indentation habituel entre `parentName` et un enfant `childName` dans
 * ce fichier. À défaut, celui des enfants de `parentName`, puis de tout le
 * fichier. Les vrais fichiers n'ont pas un pas unique.
 */
export function usualIndent(document: XmlDocument, parentName: string, childName: string): string {
  let statistics = statisticsCache.get(document);
  if (!statistics) {
    statistics = collectIndents(document);
    statisticsCache.set(document, statistics);
  }
  const counts =
    statistics.byPair.get(`${parentName} ${childName}`) ??
    statistics.byParent.get(parentName) ??
    statistics.all;
  return mostFrequent(counts)[0] ?? " ";
}

function collectIndents(document: XmlDocument): IndentStatistics {
  const statistics: IndentStatistics = { byPair: new Map(), byParent: new Map(), all: new Map() };
  const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const countIn = (table: Map<string, Map<string, number>>, name: string, key: string) => {
    const counts = table.get(name) ?? new Map<string, number>();
    table.set(name, counts);
    count(counts, key);
  };

  for (const parent of walk(document.root)) {
    for (const child of parent.children) {
      const deeper =
        child.lineIndent.length > parent.lineIndent.length && child.lineIndent.startsWith(parent.lineIndent);
      if (deeper && startsItsLine(document.text, child.start)) {
        const step = child.lineIndent.slice(parent.lineIndent.length);
        countIn(statistics.byPair, `${parent.name} ${child.name}`, step);
        countIn(statistics.byParent, parent.name, step);
        count(statistics.all, step);
      }
    }
  }
  return statistics;
}

/** Clés les plus fréquentes (plusieurs en cas d'égalité). */
export function mostFrequent(counts: Map<string, number>): string[] {
  const best = Math.max(0, ...counts.values());
  return [...counts].filter(([, total]) => total === best).map(([key]) => key);
}
