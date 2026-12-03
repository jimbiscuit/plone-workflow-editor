// The Matrix tab: all states compared, or the permissions of a single state
// against the roles.

import { type MatrixFilter, NO_FILTER } from "../src/core/view/permissions";
import { Matrix, type MatrixProps } from "./Matrix";
import { RoleGrid } from "./RoleGrid";

export type MatrixMode = "all" | "state";

const MODES: [MatrixMode, string][] = [
  ["all", "All states"],
  ["state", "One state"],
];

interface Props extends MatrixProps {
  mode: MatrixMode;
  onMode: (mode: MatrixMode) => void;
  /** The last selected state; the grid shows the first one by default. */
  roleState: string | null;
  /** The columns of the grid. */
  roles: string[];
  onAddRole: (role: string) => void;
  onFilter: (filter: MatrixFilter) => void;
}

const FILTER_HINT = "Several comma-separated terms add up.";

export function MatrixTab({ mode, onMode, roleState, roles, onAddRole, onFilter, ...matrix }: Props) {
  const { view, problems, editable, onSelect, filter } = matrix;
  const state = view.states.find(({ key }) => key === roleState) ?? view.states[0];
  // The grid of a state only has the permission filter: “Clear” only targets what is visible.
  const filtered = filter.permissions !== "" || (mode === "all" && filter.states !== "");

  const filterField = (name: keyof MatrixFilter, label: string) => (
    <label>
      {label}
      <input
        type="search"
        aria-label={`Filter the ${label.toLowerCase()}`}
        title={FILTER_HINT}
        placeholder="Filter…"
        spellCheck={false}
        value={filter[name]}
        onChange={(event) => onFilter({ ...filter, [name]: event.target.value })}
      />
    </label>
  );

  return (
    <div className="matrix-tab">
      <div className="matrix-toolbar">
        <div className="modes" role="group" aria-label="Display">
          {MODES.map(([name, label]) => (
            <button type="button" key={name} aria-pressed={mode === name} onClick={() => onMode(name)}>
              {label}
            </button>
          ))}
        </div>
        {mode === "state" && state && (
          <label>
            State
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
        {mode === "all" && filterField("states", "States")}
        {filtered && (
          <button
            type="button"
            className="link"
            onClick={() => onFilter(mode === "all" ? NO_FILTER : { ...filter, permissions: "" })}
          >
            Clear filters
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
        <p className="placeholder">This workflow has no states.</p>
      )}
    </div>
  );
}
