const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const REFERENCE = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/y;

/** Characters forbidden in XML 1.0, even as a numeric reference. */
export const FORBIDDEN_CHARACTER = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]|\p{Surrogate}/u;

/** Character designated by the `REFERENCE` groups, or `undefined` if it is forbidden. */
function characterFor(hexadecimal?: string, decimal?: string, name?: string): string | undefined {
  if (name) {
    return NAMED[name];
  }
  const code = hexadecimal ? parseInt(hexadecimal, 16) : parseInt(decimal!, 10);
  if (code > 0x10ffff) {
    return undefined;
  }
  const character = String.fromCodePoint(code);
  return FORBIDDEN_CHARACTER.test(character) ? undefined : character;
}

/** Position of the first `&` that does not open a valid reference, or -1. */
export function findInvalidReference(raw: string): number {
  for (let i = raw.indexOf("&"); i !== -1; i = raw.indexOf("&", i + 1)) {
    REFERENCE.lastIndex = i;
    const match = REFERENCE.exec(raw);
    if (!match || characterFor(match[1], match[2], match[3]) === undefined) {
      return i;
    }
  }
  return -1;
}

function expandReferences(raw: string): string {
  return raw.replace(
    new RegExp(REFERENCE.source, "g"),
    (whole, hexadecimal?: string, decimal?: string, name?: string) =>
      characterFor(hexadecimal, decimal, name) ?? whole,
  );
}

/** Value of a text, as read by an XML parser (line endings normalized to `\n`). */
export function decodeText(raw: string): string {
  return expandReferences(normalizeLineEndings(raw));
}

/** Value of an attribute: literal whitespace becomes spaces, references do not. */
export function decodeAttribute(raw: string): string {
  return expandReferences(normalizeLineEndings(raw).replace(/[\t\n]/g, " "));
}

export function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

/**
 * True if VS Code will make line endings uniform: they are of several kinds, or
 * they are lone `\r`.
 */
export function hasMixedLineEndings(text: string): boolean {
  const kinds = new Set(text.match(/\r\n|\r|\n/g));
  return kinds.size > 1 || kinds.has("\r");
}

export function assertXmlCharacters(value: string): void {
  if (FORBIDDEN_CHARACTER.test(value)) {
    throw new Error("The value contains a character forbidden in XML.");
  }
}

export function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;");
}

export function escapeAttribute(value: string, quote: '"' | "'"): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replaceAll(quote, quote === '"' ? "&quot;" : "&apos;")
    .replace(/[\t\n\r]/g, (character) => `&#${character.charCodeAt(0)};`);
}
