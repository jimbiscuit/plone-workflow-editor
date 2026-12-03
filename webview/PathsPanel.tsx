import type { TranslationsView } from "../src/core/i18n/translations";
import { PATH_LIMIT, type PathSearch, type StatePath } from "../src/core/view/paths";
import type { WorkflowView } from "../src/core/view/workflowView";
import { graphLabel } from "./translations";

/** The displayed paths: from `from` to `to`, with the one chosen in the list. */
export interface PathQuery {
  from: string;
  to: string;
  selected: string | null;
}

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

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
  // The same labels as on the arrows of the graph.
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

/** The list of paths, overlaid on the graph. */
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
    <section className="paths-panel" aria-label="Paths between two states">
      <header>
        <h2>
          Paths {stateName(from)} → {stateName(to)}
        </h2>
        <div className="actions">
          <button type="button" onClick={() => onChange({ from: to, to: from, selected: null })}>
            Swap
          </button>
          <button type="button" className="secondary" onClick={onClose} title="Escape">
            Exit
          </button>
        </div>
      </header>
      {search.distance === null ? (
        <p className="empty">
          No path from {stateName(from)} to {stateName(to)}.
        </p>
      ) : (
        <>
          <p>
            {search.truncated ? `More than ${PATH_LIMIT} paths` : count(search.paths.length, "path")}, the shortest
            in {count(search.distance, "step")}.
          </p>
          {search.truncated && (
            <p className="paths-truncated">
              Only the {PATH_LIMIT} shortest paths are listed; the highlighting is partial.
            </p>
          )}
          <ul>
            <li>
              <button type="button" className="path" aria-pressed={selected === null} onClick={() => choose(null)}>
                Overview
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
                    {count(path.hops.length, "step")}
                    {path.hops.length === search.distance && <span className="badge shortest-badge">shortest</span>}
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
