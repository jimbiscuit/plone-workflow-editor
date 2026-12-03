import type { ProblemView, Severity } from "../src/core/validate/rules";
import { SEVERITY_LABELS } from "../src/core/view/problemsTable";
import type { Alert } from "./problems";

// The shape doubles the color: it is enough to tell severities apart.
const SYMBOLS: Record<Severity, string> = { error: "✕", warning: "!", info: "i" };

export function SeveritySymbol({ severity, label }: { severity: Severity; label: string }) {
  return (
    <span className={`alert-symbol ${severity}`} role="img" aria-label={label}>
      {SYMBOLS[severity]}
    </span>
  );
}

/** Alert icon; the messages are in the tooltip. */
export function AlertIcon({ alert, className }: { alert: Alert; className?: string }) {
  const text = alert.messages.join("\n");
  return (
    <span className={className ? `alert ${className}` : "alert"} title={text}>
      <SeveritySymbol severity={alert.severity} label={`${SEVERITY_LABELS[alert.severity]} : ${text}`} />
    </span>
  );
}

/** The problems of the displayed entity. */
export function ProblemList({ problems }: { problems: ProblemView[] }) {
  if (problems.length === 0) {
    return null;
  }
  return (
    <ul className="problems">
      {problems.map(({ severity, message }, index) => (
        <li key={index}>
          <SeveritySymbol severity={severity} label={SEVERITY_LABELS[severity]} />
          <span>{message}</span>
        </li>
      ))}
    </ul>
  );
}
