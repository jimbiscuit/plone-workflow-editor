// L'onglet Matrice : tous les états comparés, ou les permissions d'un seul état
// contre les rôles.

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
}

export function MatrixTab({ mode, onMode, roleState, roles, onAddRole, ...matrix }: Props) {
  const { view, problems, editable, onSelect } = matrix;
  const state = view.states.find(({ key }) => key === roleState) ?? view.states[0];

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
      </div>
      {mode === "all" ? (
        <Matrix {...matrix} />
      ) : state ? (
        <RoleGrid
          view={view}
          state={state}
          roles={roles}
          onAddRole={onAddRole}
          problems={problems}
          editable={editable}
        />
      ) : (
        <p className="placeholder">Ce workflow n'a aucun état.</p>
      )}
    </div>
  );
}
