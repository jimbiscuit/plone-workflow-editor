/** XML mal formé, ou contenu qu'on ne sait pas lire. */
export class XmlError extends Error {
  /** Position dans le texte, en unités UTF-16 comme les chaînes JavaScript. */
  readonly offset: number;
  /** Numéro de ligne, à partir de 1. */
  readonly line: number;

  constructor(text: string, offset: number, message: string) {
    super(message);
    this.name = "XmlError";
    this.offset = offset;
    this.line = lineAt(text, offset);
  }
}

export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
    line++;
  }
  return line;
}
