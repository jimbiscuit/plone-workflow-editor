import { XmlError } from "../core/xml/errors";
import type { Baseline } from "./gitBaseline";

/**
 * Les différences à envoyer à une webview : seulement quand elles changent. Au
 * départ la webview n'en a pas, donc rien n'est envoyé hors d'un dépôt.
 */
export class ChangeFeed<Side, Diff> {
  private sent = JSON.stringify(null);
  /** La version au commit n'est analysée qu'une fois. */
  private parsed: { baseline: Baseline; side: Side | undefined } | undefined;

  constructor(
    private readonly read: (text: string) => Side,
    private readonly compare: (base: Side | null, current: Side) => Diff | null,
  ) {}

  /** La webview vient d'être (re)créée. */
  reset(): void {
    this.sent = JSON.stringify(null);
  }

  /** `undefined` : rien à envoyer. */
  next(baseline: Baseline, current: Side): { changes: Diff | null } | undefined {
    const changes = this.between(baseline, current);
    const serialized = JSON.stringify(changes);
    if (serialized === this.sent) {
      return undefined;
    }
    this.sent = serialized;
    return { changes };
  }

  private between(baseline: Baseline, current: Side): Diff | null {
    try {
      if (baseline.kind !== "committed") {
        return baseline.kind === "new" ? this.compare(null, current) : null;
      }
      if (this.parsed?.baseline !== baseline) {
        this.parsed = { baseline, side: this.parse(baseline.text) };
      }
      return this.parsed.side === undefined ? null : this.compare(this.parsed.side, current);
    } catch (error) {
      // Les marques ne sont qu'une aide : l'éditeur reste utilisable sans elles.
      console.error(error);
      return null;
    }
  }

  /** `undefined` si la version au commit n'est pas lisible : il n'y a alors rien à marquer. */
  private parse(text: string): Side | undefined {
    try {
      return this.read(text);
    } catch (error) {
      if (!(error instanceof XmlError)) {
        throw error;
      }
      return undefined;
    }
  }
}
