// L'onglet Erreurs : toutes les anomalies du workflow ouvert, filtrées et
// regroupées. Choisir une ligne montre son entité dans le panneau de droite.

import type { ProblemView, Severity } from "../src/core/validate/rules";
import {
  DEFAULT_QUERY,
  elementLabel,
  filterProblems,
  type GroupBy,
  GROUPINGS,
  groupProblems,
  offeredRules,
  type ProblemsQuery,
  SEVERITY_LABELS,
  SEVERITY_ORDER,
  severityCounts,
} from "../src/core/view/problemsTable";
import type { EntityRef } from "../src/core/view/workflowView";
import { SeveritySymbol } from "./Alert";
import { sameRef } from "./problems";

/** Chaque colonne et sa classe, quand la feuille de style la vise dans son en-tête. */
const COLUMNS: [label: string, className?: string][] = [
  ["Sévérité"],
  ["Règle"],
  ["Élément"],
  ["Permission", "permission-column"],
  ["Message"],
];

interface Props {
  problems: ProblemView[];
  query: ProblemsQuery;
  onQuery: (query: ProblemsQuery) => void;
  selection: EntityRef;
  onSelect: (ref: EntityRef) => void;
}

export function ProblemsTab({ problems, query, onQuery, selection, onSelect }: Props) {
  const change = (changed: Partial<ProblemsQuery>) => onQuery({ ...query, ...changed });
  // Le regroupement n'est pas un filtre : il reste.
  const clearFilters = () =>
    change({ text: DEFAULT_QUERY.text, hidden: DEFAULT_QUERY.hidden, rule: DEFAULT_QUERY.rule });
  const toggleSeverity = (severity: Severity) =>
    change({
      hidden: query.hidden.includes(severity)
        ? query.hidden.filter((hidden) => hidden !== severity)
        : [...query.hidden, severity],
    });
  const toggleGroup = (key: string) =>
    change({
      collapsed: query.collapsed.includes(key)
        ? query.collapsed.filter((collapsed) => collapsed !== key)
        : [...query.collapsed, key],
    });

  const shown = filterProblems(problems, query);
  const counts = severityCounts(problems, query);
  const filtered = query.text !== "" || query.hidden.length > 0 || query.rule !== null;
  const groups = query.groupBy === "none" ? null : groupProblems(shown, query.groupBy);

  const row = (problem: ProblemView, index: number) => {
    const { severity, ruleId, ref, permission, message } = problem;
    return (
      <tr
        key={index}
        className={sameRef(ref, selection) ? "problem selected" : "problem"}
        onClick={() => onSelect(ref)}
      >
        <td className="severity-cell" title={SEVERITY_LABELS[severity]}>
          {/* Le libellé écrit suffit aux lecteurs d'écran. */}
          <span aria-hidden="true">
            <SeveritySymbol severity={severity} label={SEVERITY_LABELS[severity]} />
          </span>{" "}
          <span className="severity-label">{SEVERITY_LABELS[severity]}</span>
        </td>
        <td className="rule-cell">
          <code>{ruleId}</code>
        </td>
        <td className="element-cell">
          {/* Pour le clavier : son clic remonte à la ligne. */}
          <button type="button" className="link">
            {elementLabel(ref)}
          </button>
        </td>
        <td className="permission-column">{permission ?? <span className="empty">—</span>}</td>
        <td className="message-cell">{message}</td>
      </tr>
    );
  };

  return (
    <div className="problems-tab">
      <div className="problems-toolbar">
        <input
          type="search"
          aria-label="Rechercher dans les erreurs"
          placeholder="Rechercher…"
          value={query.text}
          onChange={(event) => change({ text: event.target.value })}
        />
        <div className="severities" role="group" aria-label="Sévérités affichées">
          {SEVERITY_ORDER.map((severity) => (
            <button
              type="button"
              key={severity}
              aria-pressed={!query.hidden.includes(severity)}
              onClick={() => toggleSeverity(severity)}
            >
              <span aria-hidden="true">
                <SeveritySymbol severity={severity} label={SEVERITY_LABELS[severity]} />
              </span>
              {SEVERITY_LABELS[severity]} ({counts[severity]})
            </button>
          ))}
        </div>
        <label>
          Règle
          <select value={query.rule ?? ""} onChange={(event) => change({ rule: event.target.value || null })}>
            <option value="">Toutes</option>
            {offeredRules(problems, query).map((rule) => (
              <option key={rule} value={rule}>
                {rule}
              </option>
            ))}
          </select>
        </label>
        <label>
          Grouper par
          <select
            value={query.groupBy}
            // Les clés des groupes repliés ne valent que pour un regroupement.
            onChange={(event) => change({ groupBy: event.target.value as GroupBy, collapsed: [] })}
          >
            {GROUPINGS.map(([name, label]) => (
              <option key={name} value={name}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="problems-count" role="status">
          {filtered ? `${shown.length} sur ${problems.length}` : ""}
        </span>
        {filtered && (
          <button type="button" className="link" onClick={clearFilters}>
            Effacer les filtres
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="placeholder">
          {problems.length === 0 ? "Aucune anomalie." : "Aucune ligne ne correspond aux filtres."}
        </p>
      ) : (
        <div className="problems-scroll">
          <table>
            <thead>
              <tr>
                {COLUMNS.map(([label, className]) => (
                  <th key={label} className={className} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            {groups ? (
              groups.map((group) => {
                const open = !query.collapsed.includes(group.key);
                return (
                  <tbody key={group.key}>
                    <tr className="group-row">
                      <th colSpan={COLUMNS.length} scope="rowgroup">
                        <button type="button" aria-expanded={open} onClick={() => toggleGroup(group.key)}>
                          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
                          <span>
                            {group.label} ({group.problems.length})
                          </span>
                        </button>
                      </th>
                    </tr>
                    {open && group.problems.map(row)}
                  </tbody>
                );
              })
            ) : (
              <tbody>{shown.map(row)}</tbody>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
