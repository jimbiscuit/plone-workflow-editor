import type { TranslationsView } from "../src/core/i18n/translations";
import { PATH_LIMIT, type PathSearch, type StatePath } from "../src/core/view/paths";
import type { WorkflowView } from "../src/core/view/workflowView";
import { graphLabel } from "./translations";

/** Les chemins affichés : de `from` vers `to`, avec celui choisi dans la liste. */
export interface PathQuery {
  from: string;
  to: string;
  selected: string | null;
}

const count = (value: number, noun: string) => `${value} ${noun}${value > 1 ? "s" : ""}`;

type StateName = (key: string) => string;

function Chain({
  view,
  translated,
  stateName,
  path,
}: {
  view: WorkflowView;
  translated: TranslationsView | null;
  stateName: StateName;
  path: StatePath;
}) {
  // Les mêmes libellés que sur les flèches du graphe.
  const names = new Map(
    view.edges.map(({ key, transitionId, transitionKey }) => [
      key,
      (transitionKey !== null && graphLabel(translated, "transition", transitionKey)?.text) || transitionId,
    ]),
  );
  return (
    <span className="path-chain">
      <span className="path-state">{stateName(path.states[0]!)}</span>
      {path.hops.map((hop) => (
        <span className="path-hop" key={hop.target}>
          <span className="path-transitions">
            {" "}
            → {[...new Set(hop.edgeKeys.map((key) => names.get(key)))].join(" | ")} →{" "}
          </span>
          <span className="path-state">{stateName(hop.target)}</span>
        </span>
      ))}
    </span>
  );
}

/** La liste des chemins, superposée au graphe. */
export function PathsPanel({
  view,
  translated,
  query,
  search,
  onChange,
  onClose,
}: {
  view: WorkflowView;
  translated: TranslationsView | null;
  query: PathQuery;
  search: PathSearch;
  onChange: (query: PathQuery) => void;
  onClose: () => void;
}) {
  const { from, to } = query;
  const stateName: StateName = (key) => graphLabel(translated, "state", key)?.text ?? key;
  const selected = search.paths.some(({ key }) => key === query.selected) ? query.selected : null;
  const choose = (key: string | null) => onChange({ from, to, selected: key });
  return (
    <section className="paths-panel" aria-label="Chemins entre deux états">
      <header>
        <h2>
          Chemins {stateName(from)} → {stateName(to)}
        </h2>
        <div className="actions">
          <button type="button" onClick={() => onChange({ from: to, to: from, selected: null })}>
            Inverser
          </button>
          <button type="button" className="secondary" onClick={onClose} title="Échap">
            Quitter
          </button>
        </div>
      </header>
      {search.distance === null ? (
        <p className="empty">
          Aucun chemin de {stateName(from)} vers {stateName(to)}.
        </p>
      ) : (
        <>
          <p>
            {search.truncated ? `Plus de ${PATH_LIMIT} chemins` : count(search.paths.length, "chemin")}, le plus court
            en {count(search.distance, "étape")}.
          </p>
          {search.truncated && (
            <p className="paths-truncated">
              Seuls les {PATH_LIMIT} chemins les plus courts sont listés ; la mise en évidence est partielle.
            </p>
          )}
          <ul>
            <li>
              <button type="button" className="path" aria-pressed={selected === null} onClick={() => choose(null)}>
                Vue d'ensemble
              </button>
            </li>
            {search.paths.map((path) => (
              <li key={path.key}>
                <button
                  type="button"
                  className="path"
                  aria-pressed={selected === path.key}
                  onClick={() => choose(selected === path.key ? null : path.key)}
                >
                  <span className="path-length">
                    {count(path.hops.length, "étape")}
                    {path.hops.length === search.distance && <span className="badge shortest-badge">plus court</span>}
                  </span>
                  <Chain view={view} translated={translated} stateName={stateName} path={path} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
