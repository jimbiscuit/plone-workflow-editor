import { XmlError } from "../core/xml/errors";
import type { Baseline } from "./gitBaseline";

/**
 * The differences to send to a webview: only when they change. At first the
 * webview has none, so nothing is sent outside a repository.
 */
export class ChangeFeed<Side, Diff> {
  private sent = JSON.stringify(null);
  /** The committed version is only analyzed once. */
  private parsed: { baseline: Baseline; side: Side | undefined } | undefined;

  constructor(
    private readonly read: (text: string) => Side,
    private readonly compare: (base: Side | null, current: Side) => Diff | null,
  ) {}

  /** The webview has just been (re)created. */
  reset(): void {
    this.sent = JSON.stringify(null);
  }

  /** `undefined`: nothing to send. */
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
      // The marks are only a help: the editor stays usable without them.
      console.error(error);
      return null;
    }
  }

  /** `undefined` if the committed version is not readable: there is then nothing to mark. */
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
