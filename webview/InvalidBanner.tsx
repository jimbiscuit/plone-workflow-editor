import { postMessage } from "./vscodeApi";

interface Props {
  line: number;
  message: string;
  shown: "graphe" | "tableau" | "classement";
  /** Une version plus ancienne reste affichée. */
  stale: boolean;
}

export function InvalidBanner({ line, message, shown, stale }: Props) {
  return (
    <div className="banner" role="alert">
      <span>
        <strong>XML invalide ligne {line}</strong> : {message}
        {stale && ` Le ${shown} montre la dernière version valide.`}
      </span>
      {/* Sur un XML invalide, l'extension montre la ligne en erreur. */}
      <button type="button" onClick={() => postMessage({ type: "revealInXml", ref: { kind: "workflow" } })}>
        Voir la ligne
      </button>
    </div>
  );
}
