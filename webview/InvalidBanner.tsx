import { postMessage } from "./vscodeApi";

interface Props {
  line: number;
  message: string;
  shown: "graph" | "table" | "list";
  /** An older version stays displayed. */
  stale: boolean;
}

export function InvalidBanner({ line, message, shown, stale }: Props) {
  return (
    <div className="banner" role="alert">
      <span>
        <strong>Invalid XML at line {line}</strong>: {message}
        {stale && ` The ${shown} shows the last valid version.`}
      </span>
      {/* On invalid XML, the extension shows the line in error. */}
      <button type="button" onClick={() => postMessage({ type: "revealInXml", ref: { kind: "workflow" } })}>
        Go to line
      </button>
    </div>
  );
}
