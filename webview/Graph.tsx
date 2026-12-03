import {
  Background,
  type ColorMode,
  ControlButton,
  Controls,
  MarkerType,
  type NodeChangeset,
  type OnConnectEnd,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { graphOverlay, type OverlayNode } from "../src/core/diff/display";
import type { WorkflowDiff } from "../src/core/diff/types";
import type { TranslationsView } from "../src/core/i18n/translations";
import { bendKey, placeNodes, type Position, type Positions } from "../src/core/layout/positions";
import { graphTargets } from "../src/core/view/graphSearch";
import { findPaths, pathEmphasis } from "../src/core/view/paths";
import type { ProblemView } from "../src/core/validate/rules";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { ChangesContext } from "./ChangeMark";
import { ClipboardContext, permissionItems, targetsOf } from "./clipboard";
import { ContextMenu, type MenuItem, type MenuState } from "./ContextMenu";
import { duplicateRequest, sendOperation, setDisplayedPositions } from "./editing";
import { type ArrowEdge, edgeTypes, type Emphasis, type GraphNode, NODE_SIZE, nodeTypes } from "./graphElements";
import { GraphSearch } from "./GraphSearch";
import { layoutWithElk } from "./layoutWithElk";
import { isMarking, toggleMark } from "./marks";
import { type PathQuery, PathsPanel } from "./PathsPanel";
import { alertOf, problemsOf, problemsOfEdge } from "./problems";
import { ShowRolesContext } from "./showRoles";
import { graphLabel } from "./translations";
import { onMessage, persist, persistedState, postMessage } from "./vscodeApi";

/**
 * `fitView` ignores arrows: without a ceiling or a margin, the loops of a small
 * graph go out of the frame. The margin is a percentage: a bare number counts in pixels.
 */
const FIT_VIEW = { maxZoom: 1, padding: "6%" } as const;

const resetLayout = () => postMessage({ type: "resetLayout" });

/** Below this, a gesture on a handle is a click, not a drawn arrow. */
const MIN_CONNECTION_DRAG = 12;

interface Props {
  view: WorkflowView;
  /** Do not affect the layout. */
  problems: ProblemView[];
  /** Positions stored by the extension. A new object replaces them all. */
  saved: Positions;
  selection: EntityRef;
  onSelect: (ref: EntityRef) => void;
  /** Multiple selection of states, shared with the matrix. */
  marked: string[];
  onMark: (keys: string[]) => void;
  /** False when the XML is invalid. */
  editable: boolean;
  /** The translations to write instead of ids; `null` to keep the latter. */
  translated: TranslationsView | null;
  /** The paths to highlight; `null` outside this mode. */
  paths: PathQuery | null;
  onPaths: (query: PathQuery | null) => void;
  /** Shows the paths from one state to another. */
  onOpenPaths: (from: string, to: string) => void;
  /** An element to frame, requested from another tab or a panel. */
  reveal: EntityRef | null;
  onRevealed: () => void;
}

/** A view and the nodes placed for it: arrows never precede their nodes. */
interface Placed {
  view: WorkflowView;
  /** The stored positions the placement started from. */
  saved: Positions;
  nodes: GraphNode[];
  /** Offsets of the bent arrows, by arrow key. */
  bends: Positions;
}

function nodesOf(view: WorkflowView, positions: Positions): GraphNode[] {
  const common = (key: string) => ({ id: key, position: positions[key]!, ...NODE_SIZE });
  return [
    ...view.states.map((state): GraphNode => ({
      ...common(state.key),
      type: "state",
      data: {
        id: state.id,
        title: state.title,
        initial: state.key === view.initialStateKey,
        duplicate: view.states.some((other) => other.id === state.id && other.key !== state.key),
      },
    })),
    ...view.ghosts.map((ghost): GraphNode => ({
      ...common(ghost.key),
      type: "ghost",
      data: { missing: ghost.missing, name: ghost.name },
    })),
  ];
}

const bendsOf = (view: WorkflowView, positions: Positions): Positions =>
  Object.fromEntries(
    view.edges.flatMap(({ key }) => {
      const stored = bendKey(key);
      return Object.hasOwn(positions, stored) ? [[key, positions[stored]!] as const] : [];
    }),
  );

const positionsOf = (nodes: GraphNode[]): Positions =>
  Object.fromEntries(nodes.map(({ id, position }) => [id, { x: position.x, y: position.y }]));

/** Gap between a deleted node without a stored position and those linked to it. */
const REMOVED_GAP = 70;

/**
 * The deleted nodes, around the placed nodes, which do not move. Each one gets
 * its stored position back, otherwise it is placed near its neighbors.
 */
function removedNodes(
  removed: OverlayNode[],
  edges: { source: string; target: string }[],
  placed: GraphNode[],
  known: Positions,
): GraphNode[] {
  if (removed.length === 0) {
    return [];
  }
  const positions = positionsOf(placed);
  const all = Object.values(positions);
  const below = {
    x: all.length > 0 ? Math.min(...all.map(({ x }) => x)) : 0,
    y: all.length > 0 ? Math.max(...all.map(({ y }) => y)) + NODE_SIZE.height + REMOVED_GAP : 0,
  };
  const near = (id: string): Position => {
    const neighbours = edges.flatMap(({ source, target }) => {
      const other = source === id ? target : target === id ? source : undefined;
      return (other !== undefined && positions[other]) || [];
    });
    const average = (values: number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
    return neighbours.length === 0
      ? below
      : {
          x: average(neighbours.map(({ x }) => x)),
          y: Math.max(...neighbours.map(({ y }) => y)) + NODE_SIZE.height + REMOVED_GAP,
        };
  };
  const sizes = Object.fromEntries([...Object.keys(positions), ...removed.map(({ id }) => id)].map((id) => [id, NODE_SIZE]));
  const computed = Object.fromEntries(
    removed.map(({ id, key }) => [id, Object.hasOwn(known, key) ? known[key]! : near(id)]),
  );
  const result = placeNodes(positions, computed, sizes);
  return removed.map(
    ({ id, kind, name }): GraphNode => ({
      id,
      type: "removed",
      data: { kind, name },
      position: result[id]!,
      ...NODE_SIZE,
      draggable: false,
      selectable: false,
      connectable: false,
    }),
  );
}

const pointOf = (event: MouseEvent | TouchEvent): { x: number; y: number } => {
  const point = "changedTouches" in event ? event.changedTouches[0]! : event;
  return { x: point.clientX, y: point.clientY };
};

export function Graph({
  view,
  problems,
  saved,
  selection,
  onSelect,
  marked,
  onMark,
  editable,
  translated,
  paths,
  onPaths,
  onOpenPaths,
  reveal,
  onRevealed,
}: Props) {
  const clipboard = useContext(ClipboardContext);
  const changes: WorkflowDiff | null = useContext(ChangesContext);
  const showRoles = useContext(ShowRolesContext);
  const [placed, setPlaced] = useState<Placed>();
  const [failure, setFailure] = useState<string>();
  /** Stored or already displayed positions, including those of temporarily absent nodes. */
  const known = useRef<Positions>({});
  const source = useRef<Positions>(undefined);
  const [initialViewport] = useState(() => persistedState().viewport);
  const colorMode = useColorMode();
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const flow = useRef<ReactFlowInstance<GraphNode, ArrowEdge>>(undefined);
  const dragStart = useRef<{ x: number; y: number }>(undefined);
  const container = useRef<HTMLDivElement>(null);
  /** The graph has just been rearranged: to be reframed once its nodes are placed. */
  const refit = useRef(false);
  /** For gestures on arrows, which are not recomputed when a node moves. */
  const latest = useRef<Placed>(undefined);

  // `nodePositions` precedes the model of an edit: renamed or created nodes keep their place.
  useEffect(
    () =>
      onMessage((message) => {
        if (message.type === "layout" && message.reset) {
          refit.current = true;
        }
        if (message.type !== "nodePositions") {
          return;
        }
        const before = known.current;
        // All copies start from the positions before the edit.
        const copied = Object.entries(message.copies).flatMap(([key, from]) => {
          const position = before[from];
          return position ? [[key, position] as const] : [];
        });
        known.current = { ...before, ...Object.fromEntries(copied), ...message.positions };
      }),
    [],
  );

  // The actions of an open menu designate elements that may have changed.
  useEffect(closeMenu, [view, editable, closeMenu]);

  useEffect(() => {
    latest.current = placed;
    setDisplayedPositions(placed ? positionsOf(placed.nodes) : {});
  }, [placed]);

  /** Bends an arrow, or straightens it with a zero offset. The XML is not touched. */
  const bendArrow = useCallback((edgeKey: string, bend: Position) => {
    if (!latest.current) {
      return;
    }
    // The nodes are stored along with it, as after moving one of them.
    const positions = { ...positionsOf(latest.current.nodes), [bendKey(edgeKey)]: bend };
    known.current = { ...known.current, ...positions };
    setPlaced((current) => current && { ...current, bends: { ...current.bends, [edgeKey]: bend } });
    postMessage({ type: "moveNodes", positions });
  }, []);

  const openMenu = useCallback(
    (event: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) => {
      event.preventDefault();
      const offered = items.filter((item) => editable || item.always);
      setMenu(offered.length > 0 ? { x: event.clientX, y: event.clientY, items: offered } : undefined);
    },
    [editable],
  );

  const stateItems = (key: string): MenuItem[] => [
    { label: "Rename…", action: () => sendOperation({ type: "renameState", key }) },
    { label: "Duplicate…", action: () => sendOperation(duplicateRequest(key)) },
    {
      label: "Set as initial state",
      disabled: key === view.initialStateKey,
      action: () => sendOperation({ type: "setInitialState", key }),
    },
    { label: "Delete", action: () => sendOperation({ type: "deleteState", key }) },
    ...(marked.length === 2 && marked.includes(key)
      ? [
          {
            label: `Paths from ${marked[0]} to ${marked[1]}`,
            always: true,
            action: () => onOpenPaths(marked[0]!, marked[1]!),
          },
        ]
      : []),
    ...permissionItems(view, clipboard, key, targetsOf(marked, key), showRoles),
  ];

  const paneItems = (event: { clientX: number; clientY: number }): MenuItem[] => {
    const point = flow.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    // The new node is centered on the click.
    const position = point && {
      x: Math.round(point.x - NODE_SIZE.width / 2),
      y: Math.round(point.y - NODE_SIZE.height / 2),
    };
    return [
      { label: "New state…", action: () => sendOperation({ type: "createState", position }) },
      // Does not touch the XML: offered even if it is invalid.
      { label: "Rearrange the graph…", always: true, action: resetLayout },
    ];
  };

  /** An arrow can be dropped anywhere on a state, including its source. */
  const onConnectEnd: OnConnectEnd = (event, connection) => {
    const start = dragStart.current;
    dragStart.current = undefined;
    const end = pointOf(event);
    if (!start || !connection.fromNode || Math.hypot(end.x - start.x, end.y - start.y) < MIN_CONNECTION_DRAG) {
      return;
    }
    const target = document
      .elementFromPoint(end.x, end.y)
      ?.closest(".react-flow__node-state")
      ?.getAttribute("data-id");
    if (target) {
      sendOperation({ type: "connect", source: connection.fromNode.id, target });
    }
  };

  useEffect(() => {
    let outdated = false;
    if (source.current !== saved) {
      source.current = saved;
      known.current = saved;
    }

    const place = async () => {
      const keys = [...view.states, ...view.ghosts].map(({ key }) => key);
      // The ghost of a vanished state takes its place.
      for (const { key, missing, name } of view.ghosts) {
        if (missing === "state" && !Object.hasOwn(known.current, key) && Object.hasOwn(known.current, name)) {
          known.current = { ...known.current, [key]: known.current[name]! };
        }
      }
      let computed: Positions = {};
      let problem: string | undefined;
      // ELK is only useful if nodes without a position remain.
      if (keys.some((key) => !Object.hasOwn(known.current, key))) {
        try {
          computed = await layoutWithElk(view);
        } catch (error) {
          problem = `Automatic layout failed: ${String(error)}`;
        }
      }
      if (outdated) {
        return;
      }
      const sizes = Object.fromEntries(keys.map((key) => [key, NODE_SIZE]));
      const positions = placeNodes(known.current, computed, sizes);
      // On failure, the fallback positions are not retained.
      if (!problem) {
        known.current = { ...known.current, ...positions };
      }
      setFailure(problem);
      setPlaced({ view, saved, nodes: nodesOf(view, positions), bends: bendsOf(view, known.current) });
    };
    void place();

    return () => {
      outdated = true;
    };
  }, [view, saved]);

  const shownSaved = placed?.saved;
  useEffect(() => {
    if (!refit.current) {
      return;
    }
    // On the next frame: React Flow then has the new positions.
    const frame = requestAnimationFrame(() => {
      refit.current = false;
      void flow.current?.fitView(FIT_VIEW);
    });
    return () => cancelAnimationFrame(frame);
  }, [shownSaved]);

  /** Frames a state, or the states a transition links, without exceeding scale 1. */
  const frame = useCallback((ref: EntityRef) => {
    const targets = latest.current ? graphTargets(latest.current.view, ref) : [];
    // A transition without arrows has nothing to frame: the view does not move.
    if (targets.length > 0) {
      void flow.current?.fitView({ nodes: targets.map((id) => ({ id })), maxZoom: 1, padding: "10%", duration: 300 });
    }
  }, []);

  const ready = placed !== undefined;
  useEffect(() => {
    if (!reveal || !ready) {
      return;
    }
    // Two frames later: coming from another tab, the graph changed width,
    // and React Flow has not measured it yet.
    let next = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => {
        frame(reveal);
        onRevealed();
      });
    });
    return () => cancelAnimationFrame(next);
  }, [reveal, ready, frame, onRevealed]);

  const nodeCount = placed?.nodes.length;
  const shownView = placed?.view;
  useEffect(() => {
    if (shownView && nodeCount !== undefined) {
      postMessage({ type: "rendered", nodes: nodeCount, edges: shownView.edges.length });
    }
  }, [shownView, nodeCount]);

  // From the placed view, like the arrows. Deleted nodes stay apart: they are
  // neither stored, nor laid out by ELK, nor counted.
  const overlay = useMemo(
    () => (shownView ? graphOverlay(shownView, changes) : null),
    // `shownSaved`: after a rearrangement, deleted nodes are placed again too.
    [shownView, changes, shownSaved],
  );
  const [removed, setRemoved] = useState<{ overlay: typeof overlay; nodes: GraphNode[] }>({
    overlay: null,
    nodes: [],
  });
  // Recomputed when the view, the differences or the layout change, not during a move.
  // During rendering, not after: the first framing of the graph must count them.
  if (removed.overlay !== overlay) {
    const nodes = overlay ? removedNodes(overlay.nodes, overlay.edges, placed?.nodes ?? [], known.current) : [];
    setRemoved({
      overlay,
      // The dimensions measured by React Flow are kept.
      nodes: nodes.map((node) => ({ ...removed.nodes.find(({ id }) => id === node.id), ...node })),
    });
  }

  const onNodesChange = useCallback((changes: NodeChangeset<GraphNode>) => {
    setPlaced((current) => current && { ...current, nodes: changes.applyTo(current.nodes) });
    setRemoved((current) => ({ ...current, nodes: changes.applyTo(current.nodes) }));
  }, []);

  const onNodeDragStop = (_: unknown, __: GraphNode, dragged: GraphNode[]) => {
    const moved = positionsOf(dragged);
    const changed = Object.entries(moved).some(([key, { x, y }]) => {
      const before = known.current[key];
      return before?.x !== x || before.y !== y;
    });
    if (!changed || !placed) {
      return;
    }
    // All nodes are stored: the drawing stays stable when the graph evolves.
    const positions = { ...positionsOf(placed.nodes), ...moved };
    known.current = { ...known.current, ...positions };
    postMessage({ type: "moveNodes", positions });
  };

  const from = paths?.from;
  const to = paths?.to;
  // From the placed view: the highlighted arrows are the drawn ones.
  const search = useMemo(
    () => (shownView && from !== undefined && to !== undefined ? findPaths(shownView, from, to) : null),
    [shownView, from, to],
  );
  // Without any path, nothing is dimmed.
  const emphasis = useMemo(
    () => (search && search.distance !== null ? pathEmphasis(search, paths?.selected ?? null) : null),
    [search, paths?.selected],
  );

  // Escape leaves the paths, unless it is used by a menu, a field or the matrix.
  useEffect(() => {
    if (!search) {
      return;
    }
    const escape = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (
        event.key === "Escape" &&
        // A checkbox has nothing to cancel: the translation switch keeps the focus.
        !target.closest('input:not([type="checkbox"]), textarea, select') &&
        !container.current?.closest("[inert]") &&
        !document.querySelector(".context-menu, .role-prompt")
      ) {
        onPaths(null);
      }
    };
    // In capture: the context menu is still there when we look for it.
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [search, onPaths]);

  const nodes = useMemo(
    () =>
      placed?.nodes.map((node): GraphNode => {
        const selected = selection.kind === "state" && selection.key === node.id;
        // A selected element stays readable, even outside the paths.
        const className = emphasis && !selected && !emphasis.states.has(node.id) ? "dimmed" : undefined;
        if (node.type === "ghost" && overlay?.deletedGhosts.has(node.id)) {
          return { ...node, selected, className, data: { ...node.data, deleted: true } };
        }
        if (node.type !== "state") {
          return { ...node, selected, className };
        }
        const alert = alertOf(problemsOf(problems, { kind: "state", key: node.id }));
        const endpoint = !search ? undefined : node.id === from ? "A" : node.id === to ? "B" : undefined;
        // Here and not in `nodesOf`: changing labels does not restart the layout.
        const translation = graphLabel(translated, "state", node.id);
        const change = changes?.states[node.id];
        const data = { ...node.data, alert, marked: marked.includes(node.id), endpoint, translation, change } as const;
        return { ...node, selected, className, data };
      }),
    [placed?.nodes, selection, problems, marked, search, emphasis, from, to, translated, overlay, changes],
  );
  /** With the deleted nodes, dimmed when paths are highlighted. */
  const allNodes = useMemo(
    () => nodes && [...nodes, ...removed.nodes.map((node) => ({ ...node, className: emphasis ? "dimmed" : undefined }))],
    [nodes, removed.nodes, emphasis],
  );

  const bends = placed?.bends;
  const edges = useMemo(() => {
    const ranks = new Map<string, number>();
    const rankOf = (source: string, target: string) => {
      const pair = JSON.stringify([source, target]);
      const rank = ranks.get(pair) ?? 0;
      ranks.set(pair, rank + 1);
      return rank;
    };
    const arrow = { type: MarkerType.ArrowClosed, width: 18, height: 18 };
    const shown = shownView?.edges.map((edge): ArrowEdge => {
      const rank = rankOf(edge.source, edge.target);
      const change = changes && Object.hasOwn(changes.edges, edge.key) ? changes.edges[edge.key] : undefined;
      // Without a transition, there is only the source state to show.
      const ref: EntityRef =
        edge.transitionKey === null
          ? { kind: "state", key: edge.source }
          : { kind: "transition", key: edge.transitionKey };
      // A shared transition highlights all its arrows.
      const selected = selection.kind === "transition" && selection.key === edge.transitionKey;
      const broken = shownView.ghosts.some(({ key }) => key === edge.target);
      const level: Emphasis | undefined = !emphasis
        ? undefined
        : emphasis.strong.has(edge.key)
          ? "path-strong"
          : emphasis.normal.has(edge.key)
            ? "on-path"
            : selected
              ? undefined
              : "dimmed";
      // A transition that is not found has no title: its id remains.
      const translation =
        edge.transitionKey === null ? undefined : graphLabel(translated, "transition", edge.transitionKey);
      const bend = bends && Object.hasOwn(bends, edge.key) ? bends[edge.key] : undefined;
      const bent = bend !== undefined && (bend.x !== 0 || bend.y !== 0);
      return {
        id: edge.key,
        type: "arrow",
        source: edge.source,
        target: edge.target,
        selected,
        zIndex: level === "path-strong" ? 2 : selected || level === "on-path" ? 1 : 0,
        className: [broken && "broken", level, change && `change-${change}`].filter(Boolean).join(" "),
        markerEnd: {
          ...arrow,
          color: selected
            ? "var(--edge-selected)"
            : level === "path-strong"
              ? "var(--path-strong)"
              : level === "on-path"
                ? "var(--path)"
                : change === "added"
                  ? "var(--added)"
                  : "var(--edge)",
        },
        data: {
          label: edge.transitionId,
          translation,
          expression: edge.expression,
          broken,
          alert: alertOf(problemsOfEdge(problems, edge)),
          rank,
          emphasis: level,
          change,
          bend,
          onBend: (next) => bendArrow(edge.key, next),
          onPick: () => onSelect(ref),
          onMenu: (event) => {
            // Otherwise the background would open its own menu.
            event.stopPropagation();
            const { transitionKey } = edge;
            openMenu(event, [
              ...(bent
                ? [{ label: "Straighten the arrow", always: true, action: () => bendArrow(edge.key, { x: 0, y: 0 }) }]
                : []),
              { label: "Delete the arrow", action: () => sendOperation({ type: "deleteExit", edge: edge.key }) },
              ...(transitionKey === null
                ? []
                : [
                    {
                      label: "Rename the transition…",
                      action: () => sendOperation({ type: "renameTransition", key: transitionKey }),
                    },
                  ]),
            ]);
          },
        },
      };
    });
    // After the others: they do not change the rank of the real arrows.
    const deleted = (overlay?.edges ?? []).map((edge): ArrowEdge => {
      const stored = bendKey(edge.key);
      const level: Emphasis | undefined = emphasis ? "dimmed" : undefined;
      return {
        id: edge.id,
        type: "arrow",
        source: edge.source,
        target: edge.target,
        selectable: false,
        className: ["removed", level].filter(Boolean).join(" "),
        markerEnd: { ...arrow, color: "var(--deleted)" },
        data: {
          label: edge.transitionId,
          expression: null,
          broken: false,
          alert: null,
          rank: rankOf(edge.source, edge.target),
          emphasis: level,
          removed: edge.transitionDeleted
            ? "Transition deleted since the last commit"
            : "Arrow deleted since the last commit",
          bend: Object.hasOwn(known.current, stored) ? known.current[stored] : undefined,
          onBend: () => {},
          onPick: () => {},
          onMenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
          },
        },
      };
    });
    return shown && [...shown, ...deleted];
  }, [shownView, bends, bendArrow, problems, selection, onSelect, openMenu, emphasis, translated, changes, overlay]);

  // An arrow waits for its two nodes to be there.
  const ids = new Set(allNodes?.map(({ id }) => id));

  if (!allNodes || !edges) {
    return <div className="graph loading">Laying out…</div>;
  }

  return (
    <div className="graph" ref={container}>
      {failure && <p className="layout-failure">{failure}</p>}
      <ReactFlow<GraphNode, ArrowEdge>
        nodes={allNodes}
        edges={edges.filter(({ source, target }) => ids.has(source) && ids.has(target))}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={colorMode}
        onNodesChange={onNodesChange}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={(event, node) => {
          if (node.type !== "state") {
            return;
          }
          if (isMarking(event)) {
            onMark(toggleMark(marked, selection, node.id));
          } else {
            onMark([]);
            onSelect({ kind: "state", key: node.id });
          }
        }}
        onEdgeClick={(_, edge) => edge.data?.onPick()}
        onPaneClick={() => {
          onMark([]);
          onSelect({ kind: "workflow" });
        }}
        onMoveEnd={(_, viewport) => persist({ viewport })}
        defaultViewport={initialViewport}
        fitView={!initialViewport}
        fitViewOptions={FIT_VIEW}
        minZoom={0.1}
        onInit={(instance) => {
          flow.current = instance;
        }}
        nodesConnectable={editable}
        connectOnClick={false}
        onConnectStart={(event) => {
          dragStart.current = pointOf(event as MouseEvent | TouchEvent);
        }}
        onConnectEnd={onConnectEnd}
        onNodeContextMenu={(event, node) => openMenu(event, node.type === "state" ? stateItems(node.id) : [])}
        onEdgeContextMenu={(event, edge) => edge.data?.onMenu(event)}
        onPaneContextMenu={(event) => openMenu(event, paneItems(event))}
        // A transition selection covers several arrows: the Delete key would be ambiguous.
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        // The keyboard arrows would move nodes without it being stored.
        disableKeyboardA11y
      >
        <Background />
        <Controls showInteractive={false}>
          <ControlButton onClick={resetLayout} title="Rearrange the graph" aria-label="Rearrange the graph">
            <ArrangeIcon />
          </ControlButton>
        </Controls>
      </ReactFlow>
      {shownView && (
        <GraphSearch
          view={shownView}
          onChoose={(ref) => {
            onMark([]);
            onSelect(ref);
            frame(ref);
          }}
        />
      )}
      {paths && search && shownView && (
        <PathsPanel
          view={shownView}
          translated={translated}
          query={paths}
          search={search}
          onChange={onPaths}
          onClose={() => onPaths(null)}
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}

/** Three nodes laid out as a tree. React Flow fills the icons of its buttons. */
const ArrangeIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5 1h6v4H8.75v2.25H13V11h2v4H9v-4h2.25V8.75h-6.5V11H7v4H1v-4h2V7.25h4.25V5H5z" />
  </svg>
);

const themeOfBody = (): ColorMode =>
  document.body.classList.contains("vscode-light") ||
  document.body.classList.contains("vscode-high-contrast-light")
    ? "light"
    : "dark";

/** React Flow theme, based on the class VS Code puts on `body`. */
function useColorMode(): ColorMode {
  const [mode, setMode] = useState(themeOfBody);
  useEffect(() => {
    const observer = new MutationObserver(() => setMode(themeOfBody()));
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return mode;
}
