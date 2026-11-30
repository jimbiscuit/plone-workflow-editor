// L'onglet Matrice : tous les états comparés, ou les permissions d'un seul état
// contre les rôles.

import { type MatrixFilter, NO_FILTER } from "../src/core/view/permissions";
import { Matrix, type MatrixProps } from "./Matrix";
import { RoleGrid } from "./RoleGrid";

export type MatrixMode = "all" | "state";

const MODES: [MatrixMode, string][] = [
  ["all", "Tous les états"],
  ["state", "Un état"],
];

interface Props extends MatrixProps {
  mode: MatrixMode;
  onMode: (mode: MatrixMode) => void;
  /** Le dernier état sélectionné ; la grille montre le premier à défaut. */
  roleState: string | null;
  /** Les colonnes de la grille. */
  roles: string[];
  onAddRole: (role: string) => void;
  onFilter: (filter: MatrixFilter) => void;
}

const FILTER_HINT = "Plusieurs termes, séparés par des virgules, s'additionnent.";

export function MatrixTab({ mode, onMode, roleState, roles, onAddRole, onFilter, ...matrix }: Props) {
  const { view, problems, editable, onSelect, filter } = matrix;
  const state = view.states.find(({ key }) => key === roleState) ?? view.states[0];
  // La grille d'un état n'a que le filtre des permissions : « Effacer » ne vise que ce qu'on voit.
  const filtered = filter.permissions !== "" || (mode === "all" && filter.states !== "");

  const filterField = (name: keyof MatrixFilter, label: string) => (
    <label>
      {label}
      <input
        type="search"
        aria-label={`Filtrer les ${label.toLowerCase()}`}
        title={FILTER_HINT}
        placeholder="Filtrer…"
        spellCheck={false}
        value={filter[name]}
        onChange={(event) => onFilter({ ...filter, [name]: event.target.value })}
      />
    </label>
  );

  return (
    <div className="matrix-tab">
      <div className="matrix-toolbar">
        <div className="modes" role="group" aria-label="Affichage">
          {MODES.map(([name, label]) => (
            <button type="button" key={name} aria-pressed={mode === name} onClick={() => onMode(name)}>
              {label}
            </button>
          ))}
        </div>
        {mode === "state" && state && (
          <label>
            État
            <select value={state.key} onChange={(event) => onSelect({ kind: "state", key: event.target.value })}>
              {view.states.map(({ key, title }) => (
                <option key={key} value={key}>
                  {title && title !== key ? `${key} : ${title}` : key}
                </option>
              ))}
            </select>
          </label>
        )}
        {filterField("permissions", "Permissions")}
        {mode === "all" && filterField("states", "États")}
        {filtered && (
          <button
            type="button"
            className="link"
            onClick={() => onFilter(mode === "all" ? NO_FILTER : { ...filter, permissions: "" })}
          >
            Effacer les filtres
          </button>
        )}
      </div>
      {mode === "all" ? (
        <Matrix {...matrix} />
      ) : state ? (
        <RoleGrid
          view={view}
          state={state}
          roles={roles}
          onAddRole={onAddRole}
          filter={filter.permissions}
          problems={problems}
          editable={editable}
        />
      ) : (
        <p className="placeholder">Ce workflow n'a aucun état.</p>
      )}
    </div>
  );
}
