// Lecture des fichiers gettext `.po`. Seules sont gardées les entrées que gettext
// utiliserait pour un msgid sans contexte.

export interface PoMessage {
  text: string;
  /** Ligne du msgid, à partir de 1. */
  line: number;
}

/** Décode selon le `charset` de l'en-tête ; en UTF-8 s'il manque ou n'est pas reconnu. */
export function decodePo(bytes: Uint8Array): string {
  // L'en-tête est en ASCII : cette première lecture suffit à le trouver.
  const charset = /"Content-Type:[^"\n]*charset=([\w.:-]+)/i.exec(new TextDecoder("latin1").decode(bytes))?.[1];
  return decoderFor(charset ?? "utf-8").decode(bytes);
}

function decoderFor(charset: string) {
  try {
    return new TextDecoder(charset);
  } catch {
    return new TextDecoder("utf-8");
  }
}

type Field = "context" | "id" | "plural" | "translation";

interface Entry {
  fields: Partial<Record<Field, string>>;
  /** Le champ que prolongent les chaînes suivantes. */
  last?: Field;
  line: number;
  fuzzy: boolean;
  broken: boolean;
}

const emptyEntry = (): Entry => ({ fields: {}, line: 0, fuzzy: false, broken: false });

const KEYWORDS: Record<string, Field> = {
  msgctxt: "context",
  msgid: "id",
  msgid_plural: "plural",
  msgstr: "translation",
};

/**
 * Les traductions par msgid. Sont écartées les entrées sans traduction, `fuzzy`,
 * avec contexte, au pluriel, obsolètes ou mal formées, et l'en-tête. Pour un
 * msgid répété, la première entrée utilisable l'emporte.
 */
export function parsePo(text: string): Map<string, PoMessage> {
  const found = new Map<string, PoMessage>();
  let entry = emptyEntry();
  const flush = () => {
    const { fields, fuzzy, broken, line } = entry;
    const { id, translation, context, plural } = fields;
    if (!broken && !fuzzy && context === undefined && plural === undefined && id && translation && !found.has(id)) {
      found.set(id, { text: translation, line });
    }
    entry = emptyEntry();
  };

  text
    .replace(/^﻿/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === "") {
        flush();
        return;
      }
      if (line.startsWith("#")) {
        // Après une traduction, un commentaire ouvre l'entrée suivante.
        if (entry.fields.translation !== undefined) {
          flush();
        }
        if (line.startsWith("#,") && line.slice(2).split(",").some((flag) => flag.trim() === "fuzzy")) {
          entry.fuzzy = true;
        }
        return;
      }
      if (line.startsWith('"')) {
        const value = unquote(line);
        if (value === undefined || entry.last === undefined) {
          entry.broken = true;
        } else {
          entry.fields[entry.last] += value;
        }
        return;
      }
      const match = /^(msgctxt|msgid_plural|msgid|msgstr)(\[\d+\])?\s*(".*)$/.exec(line);
      if (!match) {
        entry.broken = true;
        return;
      }
      const field = KEYWORDS[match[1]!]!;
      // Les entrées ne sont pas toujours séparées par une ligne vide.
      if ((field === "id" || field === "context") && entry.fields.id !== undefined) {
        flush();
      }
      if (field === "id") {
        entry.line = index + 1;
      }
      const value = unquote(match[3]!);
      if (value === undefined) {
        entry.broken = true;
      }
      entry.fields[field] = value ?? "";
      entry.last = field;
    });
  flush();
  return found;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v" };

/** Le contenu d'une chaîne entre guillemets ; `undefined` si elle est mal formée. */
function unquote(quoted: string): string | undefined {
  if (!/^"(?:[^"\\]|\\.)*"$/.test(quoted)) {
    return undefined;
  }
  return quoted.slice(1, -1).replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, escape: string) => {
    if (escape.length > 1 && escape.startsWith("x")) {
      return String.fromCharCode(parseInt(escape.slice(1), 16));
    }
    return /^[0-7]/.test(escape) ? String.fromCharCode(parseInt(escape, 8)) : (ESCAPES[escape] ?? escape);
  });
}
