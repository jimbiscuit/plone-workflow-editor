import { FORBIDDEN_CHARACTER, findInvalidReference } from "./entities";
import { XmlError } from "./errors";

/** Intervalle `[start, end)` dans le texte source. */
export interface Range {
  start: number;
  end: number;
}

export interface Attribute {
  name: string;
  /** Texte entre les guillemets, non décodé. */
  rawValue: string;
  quote: '"' | "'";
  /** Du début du nom au guillemet fermant compris. */
  range: Range;
  /** Entre les guillemets. */
  valueRange: Range;
}

export type Token = Range &
  (
    | { type: "bom" | "pi" | "doctype" | "comment" | "cdata" | "text" }
    | { type: "startTag" | "emptyTag"; name: string; attrs: Attribute[] }
    | { type: "endTag"; name: string }
  );

const NAME = /[A-Za-z_:À-�][\w.\-:·À-�]*/y;
const SPACES = /[ \t\r\n]*/y;

/**
 * Découpe le texte en jetons contigus : mis bout à bout, ils redonnent le texte
 * exact. Le texte n'est jamais normalisé.
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;

  const fail = (offset: number, message: string): never => {
    throw new XmlError(text, offset, message);
  };

  const forbidden = FORBIDDEN_CHARACTER.exec(text);
  if (forbidden) {
    fail(forbidden.index, "Caractère interdit en XML.");
  }

  const checkReferences = (start: number, end: number): void => {
    const invalid = findInvalidReference(text.slice(start, end));
    if (invalid !== -1) {
      fail(start + invalid, "« & » isolé ou entité inconnue (écrire « &amp; » pour le caractère &).");
    }
  };

  /** Position qui suit `terminator`, cherché à partir de `from`. */
  const endOf = (terminator: string, from: number, what: string): number => {
    const index = text.indexOf(terminator, from);
    return index === -1 ? fail(position, `${what} non terminé.`) : index + terminator.length;
  };

  const readName = (from: number): string | undefined => {
    NAME.lastIndex = from;
    return NAME.exec(text)?.[0];
  };

  const skipSpaces = (from: number): number => {
    SPACES.lastIndex = from;
    SPACES.exec(text);
    return SPACES.lastIndex;
  };

  const readDoctype = (): number => {
    let depth = 0;
    for (let i = position + 2; i < text.length; i++) {
      const character = text[i]!;
      if (character === '"' || character === "'") {
        const close = text.indexOf(character, i + 1);
        if (close === -1) {
          break;
        }
        i = close;
      } else if (character === "[") {
        depth++;
      } else if (character === "]") {
        depth--;
      } else if (character === ">" && depth <= 0) {
        return i + 1;
      }
    }
    return fail(position, "DOCTYPE non terminé.");
  };

  const readEndTag = (): Token => {
    const name = readName(position + 2) ?? fail(position, "Nom de balise fermante invalide.");
    const close = skipSpaces(position + 2 + name.length);
    if (text[close] !== ">") {
      fail(position, `Balise </${name}> non terminée.`);
    }
    return { type: "endTag", name, start: position, end: close + 1 };
  };

  const readStartTag = (): Token => {
    const name = readName(position + 1) ?? fail(position, "« < » non suivi d'un nom de balise (écrire « &lt; »).");
    const attrs: Attribute[] = [];
    let cursor = position + 1 + name.length;

    for (;;) {
      const next = skipSpaces(cursor);
      if (text[next] === ">") {
        return { type: "startTag", name, attrs, start: position, end: next + 1 };
      }
      if (text.startsWith("/>", next)) {
        return { type: "emptyTag", name, attrs, start: position, end: next + 2 };
      }
      const attributeName = next > cursor ? readName(next) : undefined;
      if (attributeName === undefined) {
        return fail(position, `Balise <${name}> non terminée ou mal formée.`);
      }
      const equals = skipSpaces(next + attributeName.length);
      if (text[equals] !== "=") {
        fail(next, `Attribut « ${attributeName} » sans valeur.`);
      }
      const open = skipSpaces(equals + 1);
      const quote = text[open];
      if (quote !== '"' && quote !== "'") {
        return fail(next, `Valeur de l'attribut « ${attributeName} » sans guillemets.`);
      }
      const close = text.indexOf(quote, open + 1);
      if (close === -1) {
        fail(next, `Valeur de l'attribut « ${attributeName} » non terminée.`);
      }
      const rawValue = text.slice(open + 1, close);
      if (rawValue.includes("<")) {
        fail(next, `« < » dans la valeur de l'attribut « ${attributeName} » : guillemet manquant ?`);
      }
      checkReferences(open + 1, close);
      if (attrs.some((attribute) => attribute.name === attributeName)) {
        fail(next, `Attribut « ${attributeName} » en double.`);
      }
      attrs.push({
        name: attributeName,
        rawValue,
        quote,
        range: { start: next, end: close + 1 },
        valueRange: { start: open + 1, end: close },
      });
      cursor = close + 1;
    }
  };

  const readToken = (): Token => {
    const start = position;
    if (text[start] !== "<") {
      const next = text.indexOf("<", start);
      const end = next === -1 ? text.length : next;
      checkReferences(start, end);
      const illegal = text.slice(start, end).indexOf("]]>");
      if (illegal !== -1) {
        fail(start + illegal, "« ]]> » interdit dans un texte.");
      }
      return { type: "text", start, end };
    }
    if (text.startsWith("<!--", start)) {
      const end = endOf("-->", start + 4, "Commentaire");
      if (text.indexOf("--", start + 4) < end - 3) {
        fail(start, "« -- » interdit à l'intérieur d'un commentaire.");
      }
      return { type: "comment", start, end };
    }
    if (text.startsWith("<![CDATA[", start)) {
      return { type: "cdata", start, end: endOf("]]>", start + 9, "Bloc CDATA") };
    }
    if (text.startsWith("<!DOCTYPE", start)) {
      return { type: "doctype", start, end: readDoctype() };
    }
    if (text.startsWith("<?", start)) {
      return { type: "pi", start, end: endOf("?>", start + 2, "Instruction « <? »") };
    }
    if (text.startsWith("</", start)) {
      return readEndTag();
    }
    return readStartTag();
  };

  if (text.charCodeAt(0) === 0xfeff) {
    tokens.push({ type: "bom", start: 0, end: 1 });
    position = 1;
  }
  while (position < text.length) {
    const token = readToken();
    tokens.push(token);
    position = token.end;
  }
  return tokens;
}
