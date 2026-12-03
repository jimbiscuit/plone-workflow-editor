/** Malformed XML, or content that cannot be read. */
export class XmlError extends Error {
  /** Position in the text, in UTF-16 units like JavaScript strings. */
  readonly offset: number;
  /** Line number, starting at 1. */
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
