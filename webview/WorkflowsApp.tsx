import { type DragEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mergeWorkflowGroups, type ShownGroup } from "../src/core/diff/display";
import type { WorkflowsDiff } from "../src/core/diff/types";
import type { DefinitionStatus, ExtensionToWebview } from "../src/core/protocol";
import type { TypeView, WorkflowsView } from "../src/core/view/workflowsView";
import { beforeText, ChangeMark } from "./ChangeMark";
import { ContextMenu, type MenuItem, type MenuState } from "./ContextMenu";
import { InvalidBanner } from "./InvalidBanner";
import { onMessage, persist, persistedState, postMessage } from "./vscodeApi";
import {
  ActionsButton,
  Block,
  type Dragged,
  menuAt,
  openWorkflow,
  RemovedChip,
  sendRequest,
  TypeChip,
  WorkflowMarks,
} from "./WorkflowBlock";

type Message<T extends ExtensionToWebview["type"]> = Extract<ExtensionToWebview, { type: T }>;

/** When dragging this close to an edge, the list scrolls. */
const EDGE = 60;
const SCROLL_STEP = 14;
const HIGHLIGHT_MS = 3000;

/** The `workflows.xml` editor: content types, sorted by workflow. */
export function WorkflowsApp() {
  const [fileName, setFileName] = useState<string>();
  const [view, setView] = useState<WorkflowsView>();
  const [changes, setChanges] = useState<WorkflowsDiff | null>(null);
  const [error, setError] = useState<Message<"parseError">>();
  const [statuses, setStatuses] = useState<Record<string, DefinitionStatus>>({});
  // Opening a workflow hides the webview, which is recreated on return: filter and scroll are kept.
  const [filter, setFilter] = useState(() => persistedState().filter ?? "");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  /** The workflow to bring on screen: just created, or the one we come from. */
  const [highlighted, setHighlighted] = useState<{ id: string } | null>(null);
  const openMenu = useMemo(() => menuAt(setMenu), []);

  const search = useCallback((text: string) => {
    setFilter(text);
    persist({ filter: text });
  }, []);

  useEffect(() => {
    const unsubscribe = onMessage((message) => {
      switch (message.type) {
        case "init":
          setFileName(message.fileName);
          break;
        case "workflowsModel":
          setView(message.view);
          setError(undefined);
          // The open menu and the drag may designate what has changed.
          setMenu(null);
          setDragged(null);
          postMessage({
            type: "rendered",
            nodes: message.view.types.length,
            edges: message.view.types.reduce((total, type) => total + type.workflows.length, 0),
          });
          break;
        case "workflowsChanges":
          setChanges(message.changes);
          break;
        case "definitions":
          setStatuses(message.statuses);
          break;
        case "showWorkflow":
          // The filter could hide it.
          search("");
          setHighlighted({ id: message.workflowId });
          break;
        case "parseError":
          // The last valid view stays displayed.
          setError(message);
          setMenu(null);
          setDragged(null);
          break;
      }
    });
    postMessage({ type: "ready" });
    return unsubscribe;
  }, [search]);

  const scroll = useRef<HTMLDivElement>(null);
  const loaded = view !== undefined;
  useLayoutEffect(() => {
    if (loaded) {
      scroll.current!.scrollTop = persistedState().scroll ?? 0;
    }
  }, [loaded]);

  useEffect(() => {
    if (!highlighted) {
      return;
    }
    scroll.current?.querySelector(`[data-workflow="${CSS.escape(highlighted.id)}"]`)?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  const groups = useMemo(() => view && mergeWorkflowGroups(view, changes), [view, changes]);
  const editable = error === undefined;
  const wanted = filter.trim().toLowerCase();
  const matches = (text: string) => wanted !== "" && text.toLowerCase().includes(wanted);
  const shown = groups?.workflows.filter(
    ({ workflowId, types, removed }) =>
      !wanted || matches(workflowId) || [...types, ...removed].some(({ typeId }) => matches(typeId)),
  );
  // Deleted blocks do not count.
  const present = (list: ShownGroup[]) => list.filter(({ deleted }) => !deleted).length;

  /** During a drag, `dragover` repeats even if the pointer does not move. */
  const autoScroll = (event: DragEvent<HTMLDivElement>) => {
    if (!dragged) {
      return;
    }
    const { top, bottom } = event.currentTarget.getBoundingClientRect();
    if (event.clientY < top + EDGE) {
      event.currentTarget.scrollTop -= SCROLL_STEP;
    } else if (event.clientY > bottom - EDGE) {
      event.currentTarget.scrollTop += SCROLL_STEP;
    }
  };

  const chip = (type: TypeView, detailed = false) => (
    <TypeChip
      key={type.key}
      type={type}
      // Several workflows or attributes: only the XML allows fixing them.
      movable={editable && type.attributes.length === 0 && type.workflows.length <= 1}
      editable={editable}
      match={matches(type.typeId)}
      detailed={detailed}
      change={changes?.types[type.key]}
      dragged={dragged}
      onDrag={setDragged}
      onMenu={openMenu}
    />
  );
  const removedChips = (types: TypeView[], detailed = false) =>
    types.map((type) => <RemovedChip key={`-${type.key}`} type={type} detailed={detailed} />);
  const drop = () => setDragged(null);

  const fallbackChange = changes?.defaultChain;
  const fallbackMark = fallbackChange && (
    <ChangeMark
      kind={fallbackChange.kind}
      detail={
        fallbackChange.before
          ? beforeText(fallbackChange.before.workflows.join(", ") || "no workflow")
          : undefined
      }
    />
  );

  const fallback = view?.defaultChain;
  /** `<default>` cannot be changed from here if it has attributes or several workflows. */
  const fallbackLocked = !!fallback && (fallback.attributes.length > 0 || fallback.workflows.length > 1);
  const revealDefault = () => postMessage({ type: "revealChain", target: { kind: "default" } });

  const workflowBlock = ({ workflowId, declared, types, deleted, removed }: ShownGroup) => {
    if (deleted) {
      return (
        <Block
          key={workflowId}
          removed
          dragged={dragged}
          onDrop={drop}
          empty=""
          header={
            <div className="block-title">
              <ChangeMark kind="deleted" />
              <h2 className="removed-text">{workflowId}</h2>
              {groups!.formerDefault === workflowId && <span className="mark removed-text">default</span>}
            </div>
          }
        >
          {removedChips(removed)}
        </Block>
      );
    }
    const declaration = changes && Object.hasOwn(changes.declarations, workflowId)
      ? changes.declarations[workflowId]
      : undefined;
    const undeclared = changes?.deletedDeclarations.includes(workflowId);
    const isDefault = groups!.defaultWorkflow === workflowId;
    const from = fallback?.workflows[0] ?? null;
    const items: MenuItem[] = [
      { label: "Open in the node editor", disabled: workflowId === "", action: () => openWorkflow(workflowId) },
      {
        label: "New type in this workflow…",
        disabled: !editable || workflowId === "",
        action: () => sendRequest({ type: "addType", workflowId }),
      },
      {
        label: isDefault ? "Stop using as default" : "Set as default workflow",
        disabled: !editable || fallbackLocked || workflowId === "",
        action: () => sendRequest({ type: "setDefault", from, to: isDefault ? null : workflowId }),
      },
      {
        label: "Show the declaration in the XML",
        disabled: !declared,
        action: () => postMessage({ type: "revealChain", target: { kind: "declaration", name: workflowId } }),
      },
      {
        // Offered even with types: the refusal says what to do first.
        label: "Delete the workflow…",
        disabled: !editable || !declared || workflowId === "",
        action: () => sendRequest({ type: "deleteWorkflow", workflowId }),
      },
    ];
    return (
      <Block
        key={workflowId}
        workflowId={workflowId}
        target={editable && workflowId !== "" ? workflowId : undefined}
        highlighted={highlighted?.id === workflowId}
        dragged={dragged}
        onDrop={drop}
        empty="No content type: drag one here."
        header={
          <div className="block-title" onContextMenu={(event) => openMenu(event, items)}>
            <h2>
              {workflowId === "" ? (
                <span className="empty">(workflow_id vide)</span>
              ) : (
                <button
                  type="button"
                  className="link"
                  title={`Open “${workflowId}” in the node editor`}
                  onClick={() => openWorkflow(workflowId)}
                >
                  {workflowId}
                </button>
              )}
            </h2>
            {declaration && <ChangeMark kind={declaration} detail="Its declaration" />}
            {undeclared && <ChangeMark kind="deleted" detail="Its declaration" />}
            {isDefault && (
              <span className="mark default" title="The workflow of <default>.">
                default
              </span>
            )}
            {isDefault && fallbackMark}
            {groups!.formerDefault === workflowId && (
              <>
                <ChangeMark kind="deleted" detail="No longer the default workflow" />
                <span className="mark removed-text">default</span>
              </>
            )}
            <WorkflowMarks
              declared={declared}
              status={Object.hasOwn(statuses, workflowId) ? statuses[workflowId] : undefined}
            />
            <span className="count">{types.length === 1 ? `${types.length} type` : `${types.length} types`}</span>
            <ActionsButton owner={workflowId} items={items} onMenu={openMenu} />
          </div>
        }
      >
        {[...types.map((type) => chip(type)), ...removedChips(removed)]}
      </Block>
    );
  };

  return (
    <div className="app">
      <header>
        <h1>{fileName ?? "Loading…"}</h1>
        <button type="button" onClick={() => postMessage({ type: "openAsXml" })}>
          Open the XML
        </button>
      </header>
      {error && <InvalidBanner line={error.line} message={error.message} shown="list" stale={loaded} />}
      {view && groups && shown && (
        <>
          <div className="workflows-toolbar">
            <div className="actions">
              <button type="button" disabled={!editable} onClick={() => sendRequest({ type: "createWorkflow" })}>
                New workflow
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!editable}
                onClick={() => sendRequest({ type: "addType" })}
              >
                New type
              </button>
            </div>
            <input
              type="search"
              value={filter}
              placeholder="Filter by type or workflow"
              aria-label="Filter by type or workflow"
              spellCheck={false}
              onChange={(event) => search(event.target.value)}
            />
            <span role="status">
              {wanted ? `${present(shown)} sur ${present(groups.workflows)}` : present(groups.workflows)} workflows ·{" "}
              {view.types.length} types
            </span>
          </div>
          <div
            className="workflows-scroll"
            ref={scroll}
            onScroll={(event) => persist({ scroll: event.currentTarget.scrollTop })}
            onDragOver={autoScroll}
          >
            {fallback && (fallback.workflows.length !== 1 || fallback.attributes.length > 0) && (
              <p className="default-notice">
                <code>&lt;default&gt;</code> :{" "}
                {fallback.workflows.length > 0 ? fallback.workflows.join(", ") : "no workflow"}
                {fallback.attributes.length > 0 && ` (${fallback.attributes.join(" ")})`}. {fallbackMark}{" "}
                <button type="button" className="link" onClick={revealDefault}>
                  Show in the XML
                </button>
              </p>
            )}
            {/* With no block or other row to say it. */}
            {!fallback && fallbackChange?.kind === "deleted" && !groups.formerDefault && (
              <p className="default-notice">
                <code>&lt;default&gt;</code> deleted. {fallbackMark}
              </p>
            )}
            {groups.several.types.length + groups.several.removed.length > 0 && (
              <Block
                dragged={dragged}
                onDrop={drop}
                empty=""
                header={
                  <div className="block-title warning">
                    <h2>Several workflows, to be fixed in the XML</h2>
                  </div>
                }
              >
                {[...groups.several.types.map((type) => chip(type, true)), ...removedChips(groups.several.removed, true)]}
              </Block>
            )}
            {shown.map(workflowBlock)}
            {wanted && shown.length === 0 && <p className="empty">No matching workflow.</p>}
            {/* Always there: it is a target. */}
            <Block
              target={editable ? null : undefined}
              dragged={dragged}
              onDrop={drop}
              empty="Drag a type here to remove its workflow."
              header={
                <div className="block-title">
                  <h2>No workflow</h2>
                  <span className="count">
                    {groups.unbound.types.length > 1
                      ? `${groups.unbound.types.length} types`
                      : `${groups.unbound.types.length} type`}
                  </span>
                </div>
              }
            >
              {[...groups.unbound.types.map((type) => chip(type)), ...removedChips(groups.unbound.removed)]}
            </Block>
          </div>
        </>
      )}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}
