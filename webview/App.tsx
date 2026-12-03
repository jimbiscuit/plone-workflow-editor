import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkflowDiff } from "../src/core/diff/types";
import type { TranslationsView } from "../src/core/i18n/translations";
import type { Positions } from "../src/core/layout/positions";
import type { ExtensionToWebview } from "../src/core/protocol";
import type { ProblemView } from "../src/core/validate/rules";
import { DEFAULT_QUERY, type ProblemsQuery } from "../src/core/view/problemsTable";
import {
  knownRoles,
  type MatrixFilter,
  matrixAxes,
  NO_FILTER,
  type PermissionClipboard,
  rangeBetween,
} from "../src/core/view/permissions";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { ChangesContext } from "./ChangeMark";
import { ClipboardContext, describeClipboard } from "./clipboard";
import { Graph } from "./Graph";
import { InvalidBanner } from "./InvalidBanner";
import type { MatrixCursor } from "./Matrix";
import { type MatrixMode, MatrixTab } from "./MatrixTab";
import { OrphanList } from "./OrphanList";
import type { PathQuery } from "./PathsPanel";
import { ProblemsTab } from "./ProblemsTab";
import { CellPanel } from "./panels/CellPanel";
import { Details } from "./panels/Details";
import { FormContext } from "./panels/fields";
import { ShowInGraphContext } from "./showInGraph";
import { ShowRolesContext } from "./showRoles";
import { TranslationControls } from "./TranslationControls";
import { TranslationsContext } from "./translations";
import { onMessage, persist, persistedState, postMessage } from "./vscodeApi";

type Message<T extends ExtensionToWebview["type"]> = Extract<ExtensionToWebview, { type: T }>;
type Tab = "graph" | "matrix" | "problems";

const TABS: [Tab, string][] = [
  ["graph", "Graph"],
  ["matrix", "Matrix"],
  ["problems", "Problems"],
];

export function App() {
  const [init, setInit] = useState<Message<"init">>();
  const [view, setView] = useState<WorkflowView>();
  const [problems, setProblems] = useState<ProblemView[]>([]);
  const [changes, setChanges] = useState<WorkflowDiff | null>(null);
  const [error, setError] = useState<Message<"parseError">>();
  const [saved, setSaved] = useState<Positions>();
  const [revision, setRevision] = useState(0);
  const [translations, setTranslations] = useState<TranslationsView | null>(null);
  const [showTranslations, setShowTranslations] = useState(() => persistedState().showTranslations ?? false);
  const [selection, setSelection] = useState<EntityRef>(
    () => persistedState().selection ?? { kind: "workflow" },
  );

  const [tab, setTab] = useState<Tab>(() => persistedState().tab ?? "graph");
  const [clipboard, setClipboard] = useState<PermissionClipboard | null>(null);
  const [marked, setMarked] = useState<string[]>([]);
  /** A created variable, until the workflow panel has shown it. */
  const [createdVariable, setCreatedVariable] = useState<string | null>(null);
  const variableShown = useCallback(() => setCreatedVariable(null), []);
  /** Apart from the multiple selection: entities can be viewed without leaving the paths. */
  const [paths, setPaths] = useState<PathQuery | null>(null);
  const [cursor, setCursor] = useState<MatrixCursor | null>(null);
  /** What the graph must frame, only once. */
  const [reveal, setReveal] = useState<EntityRef | null>(null);
  const revealed = useCallback(() => setReveal(null), []);
  const [matrixMode, setMatrixMode] = useState<MatrixMode>(() => persistedState().matrixMode ?? "all");
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>(() => persistedState().matrixFilter ?? NO_FILTER);
  /** Filters and grouping of the problems table. */
  const [problemsQuery, setProblemsQuery] = useState<ProblemsQuery>(() => ({
    ...DEFAULT_QUERY,
    ...persistedState().problemsQuery,
  }));
  const [roleState, setRoleState] = useState<string | null>(() => persistedState().roleState ?? null);
  /** The roles seen in the file. A role whose last use is removed stays there. */
  const [fileRoles, setFileRoles] = useState<string[]>([]);
  /** The columns added with “+”, in the order they were added. */
  const [addedRoles, setAddedRoles] = useState<string[]>([]);
  // An added column stays at the end, even once its role is written in the file.
  const roles = useMemo(
    () => [...fileRoles.filter((role) => !addedRoles.includes(role)), ...addedRoles],
    [fileRoles, addedRoles],
  );
  const addRole = (role: string) => {
    if (!roles.includes(role)) {
      setAddedRoles([...addedRoles, role]);
    }
  };

  // Choosing an entity leaves the cell selection: its panel replaces it.
  const select = useCallback((ref: EntityRef) => {
    setCursor(null);
    setSelection(ref);
    persist({ selection: ref });
    // The role grid follows the last chosen state, and its renames.
    if (ref.kind === "state") {
      setRoleState(ref.key);
      persist({ roleState: ref.key });
    }
  }, []);

  const show = useCallback((next: Tab) => {
    setTab(next);
    persist({ tab: next });
  }, []);

  const showMode = useCallback((next: MatrixMode) => {
    setMatrixMode(next);
    persist({ matrixMode: next });
  }, []);

  // The cell selection does not survive a filter: part of it could be hidden.
  const filterMatrix = useCallback((next: MatrixFilter) => {
    setCursor(null);
    setMatrixFilter(next);
    persist({ matrixFilter: next });
  }, []);

  const showQuery = useCallback((next: ProblemsQuery) => {
    setProblemsQuery(next);
    persist({ problemsQuery: next });
  }, []);

  const openPaths = useCallback(
    (from: string, to: string) => {
      setPaths({ from, to, selected: null });
      show("graph");
    },
    [show],
  );

  const showRoles = useCallback(
    (key: string) => {
      select({ kind: "state", key });
      showMode("state");
      show("matrix");
    },
    [select, showMode, show],
  );

  const showInGraph = useCallback(
    (ref: EntityRef) => {
      select(ref);
      show("graph");
      // A new object: asking for the same element again reframes it.
      setReveal({ ...ref });
    },
    [select, show],
  );

  useEffect(() => {
    const unsubscribe = onMessage((message) => {
      switch (message.type) {
        case "init":
          setInit(message);
          break;
        case "model":
          setView(message.view);
          setFileRoles((previous) => [...new Set([...previous, ...knownRoles(message.view)])].sort());
          setError(undefined);
          setRevision((previous) => previous + 1);
          break;
        case "diagnostics":
          setProblems(message.problems);
          break;
        case "changes":
          setChanges(message.changes);
          break;
        case "translations":
          setTranslations(message.translations);
          break;
        case "parseError":
          // The last valid graph stays displayed.
          setError(message);
          break;
        case "layout":
          setSaved(message.positions);
          break;
        case "select":
          select(message.ref);
          break;
        case "showVariable":
          setCreatedVariable(message.key);
          break;
        case "clipboard":
          setClipboard(message.clipboard);
          break;
      }
    });
    postMessage({ type: "ready" });
    return unsubscribe;
  }, [select]);

  const editable = error === undefined;
  const form = useMemo(() => ({ disabled: !editable, revision }), [editable, revision]);
  // A state gone from the XML leaves the multiple selection.
  const present = useMemo(
    () => marked.filter((key) => view?.states.some((state) => state.key === key)),
    [marked, view],
  );
  // The paths stay silent as long as one of their ends is missing (deleted or renamed).
  const shownPaths = useMemo(
    () =>
      paths && [paths.from, paths.to].every((key) => view?.states.some((state) => state.key === key)) ? paths : null,
    [paths, view],
  );
  // The same ones for the matrix and for the panel of its cells.
  const axes = useMemo(() => view && matrixAxes(view, matrixFilter), [view, matrixFilter]);
  const range =
    tab === "matrix" && matrixMode === "all" && axes && cursor
      ? rangeBetween(axes, cursor.anchor, cursor.focus)
      : null;

  return (
    <ChangesContext.Provider value={changes}>
      <ClipboardContext.Provider value={clipboard}>
        <ShowRolesContext.Provider value={showRoles}>
          <ShowInGraphContext.Provider value={showInGraph}>
            <TranslationsContext.Provider value={translations}>
              <div className="app">
                <header>
                  <button
                    type="button"
                    className="back"
                    title="Show this workflow in workflows.xml"
                    onClick={() => postMessage({ type: "openWorkflows" })}
                  >
                    ← workflows.xml
                  </button>
                  <h1>{init?.fileName ?? "Loading…"}</h1>
                  {view && (
                    <nav className="tabs" role="tablist">
                      {TABS.map(([name, label]) => (
                        <button type="button" role="tab" key={name} aria-selected={tab === name} onClick={() => show(name)}>
                          {label}
                          {name === "problems" && ` (${problems.length})`}
                        </button>
                      ))}
                    </nav>
                  )}
                  <span className="clipboard-status" role="status">
                    {clipboard && `Copied: ${describeClipboard(clipboard)}`}
                  </span>
                  {view && translations && (
                    <TranslationControls
                      translations={translations}
                      shown={showTranslations}
                      onShown={
                        tab === "graph"
                          ? (shown) => {
                              setShowTranslations(shown);
                              persist({ showTranslations: shown });
                            }
                          : undefined
                      }
                      onLanguage={(language) => postMessage({ type: "setLanguage", language })}
                    />
                  )}
                  <button type="button" onClick={() => postMessage({ type: "openAsXml" })}>
                    Open the XML
                  </button>
                </header>
                {error && (
                  <InvalidBanner
                    line={error.line}
                    message={error.message}
                    shown={tab === "problems" ? "table" : "graph"}
                    stale={view !== undefined}
                  />
                )}
                {view && axes && saved && (
                  <main>
                    {tab === "graph" && (
                      <OrphanList view={view} problems={problems} selection={selection} onSelect={select} />
                    )}
                    <div className="center">
                      {/* Hidden but mounted: the graph keeps its dimensions and positions. */}
                      <div className={tab === "graph" ? "layer" : "layer hidden"} inert={tab !== "graph"}>
                        <Graph
                          view={view}
                          problems={problems}
                          saved={saved}
                          selection={selection}
                          onSelect={select}
                          marked={present}
                          onMark={setMarked}
                          editable={editable}
                          translated={showTranslations && translations?.language != null ? translations : null}
                          paths={shownPaths}
                          onPaths={setPaths}
                          onOpenPaths={openPaths}
                          reveal={reveal}
                          onRevealed={revealed}
                        />
                      </div>
                      {tab === "matrix" && (
                        <div className="layer">
                          <MatrixTab
                            mode={matrixMode}
                            onMode={showMode}
                          filter={matrixFilter}
                          onFilter={filterMatrix}
                          axes={axes}
                            roleState={roleState}
                            roles={roles}
                            onAddRole={addRole}
                            view={view}
                            problems={problems}
                            cursor={cursor}
                            onCursor={setCursor}
                            selection={selection}
                            onSelect={select}
                            marked={present}
                            onMark={setMarked}
                            editable={editable}
                          />
                        </div>
                      )}
                      {tab === "problems" && (
                        <div className="layer">
                          <ProblemsTab
                            problems={problems}
                            query={problemsQuery}
                            onQuery={showQuery}
                            selection={selection}
                            onSelect={select}
                          />
                        </div>
                      )}
                    </div>
                    <FormContext.Provider value={form}>
                      {range ? (
                        <aside className="details">
                          <CellPanel view={view} range={range} problems={problems} onSelect={select} />
                        </aside>
                      ) : (
                        <Details
                          view={view}
                          problems={problems}
                          selection={selection}
                          onSelect={select}
                          marked={present}
                          onUnmark={() => setMarked([])}
                          onPaths={openPaths}
                          createdVariable={createdVariable}
                          onVariableShown={variableShown}
                        />
                      )}
                    </FormContext.Provider>
                  </main>
                )}
              </div>
            </TranslationsContext.Provider>
          </ShowInGraphContext.Provider>
        </ShowRolesContext.Provider>
      </ClipboardContext.Provider>
    </ChangesContext.Provider>
  );
}
