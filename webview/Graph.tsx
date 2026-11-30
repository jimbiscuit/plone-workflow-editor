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
 * `fitView` ignore les flèches : sans plafond ni marge, les boucles d'un petit graphe
 * sortent du cadre. La marge est en pourcentage : un nombre seul compte en pixels.
 */
const FIT_VIEW = { maxZoom: 1, padding: "6%" } as const;

const resetLayout = () => postMessage({ type: "resetLayout" });

/** En deçà, un geste sur une poignée est un clic, pas une flèche tirée. */
const MIN_CONNECTION_DRAG = 12;

interface Props {
  view: WorkflowView;
  /** N'influent pas sur la disposition. */
  problems: ProblemView[];
  /** Positions mémorisées par l'extension. Un nouvel objet les remplace toutes. */
  saved: Positions;
  selection: EntityRef;
  onSelect: (ref: EntityRef) => void;
  /** Sélection multiple d'états, commune avec la matrice. */
  marked: string[];
  onMark: (keys: string[]) => void;
  /** Faux quand le XML est invalide. */
  editable: boolean;
  /** Les traductions à écrire à la place des identifiants ; `null` pour garder ceux-ci. */
  translated: TranslationsView | null;
  /** Les chemins à mettre en évidence ; `null` hors de ce mode. */
  paths: PathQuery | null;
  onPaths: (query: PathQuery | null) => void;
  /** Montre les chemins d'un état vers un autre. */
  onOpenPaths: (from: string, to: string) => void;
  /** Un élément à cadrer, demandé depuis un autre onglet ou un panneau. */
  reveal: EntityRef | null;
  onRevealed: () => void;
}

/** Une vue et les nœuds placés pour elle : les flèches ne précèdent jamais leurs nœuds. */
interface Placed {
  view: WorkflowView;
  /** Les positions mémorisées dont le placement est parti. */
  saved: Positions;
  nodes: GraphNode[];
  /** Décalages des flèches déviées, par clé de flèche. */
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

/** Écart entre un nœud supprimé sans position mémorisée et ceux qui lui étaient reliés. */
const REMOVED_GAP = 70;

/**
 * Les nœuds supprimés, autour des nœuds placés qui, eux, ne bougent pas. Chacun
 * reprend sa position mémorisée, sinon il se place près de ses voisins.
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
  /** Positions mémorisées ou déjà affichées, y compris de nœuds momentanément absents. */
  const known = useRef<Positions>({});
  const source = useRef<Positions>(undefined);
  const [initialViewport] = useState(() => persistedState().viewport);
  const colorMode = useColorMode();
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const flow = useRef<ReactFlowInstance<GraphNode, ArrowEdge>>(undefined);
  const dragStart = useRef<{ x: number; y: number }>(undefined);
  const container = useRef<HTMLDivElement>(null);
  /** Le graphe vient d'être réorganisé : à recadrer une fois ses nœuds placés. */
  const refit = useRef(false);
  /** Pour les gestes sur les flèches, qui ne sont pas recalculées quand un nœud bouge. */
  const latest = useRef<Placed>(undefined);

  // `nodePositions` précède le modèle d'une édition : les nœuds renommés ou créés gardent leur place.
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
        // Toutes les copies partent des positions d'avant l'édition.
        const copied = Object.entries(message.copies).flatMap(([key, from]) => {
          const position = before[from];
          return position ? [[key, position] as const] : [];
        });
        known.current = { ...before, ...Object.fromEntries(copied), ...message.positions };
      }),
    [],
  );

  // Les actions d'un menu ouvert désignent des éléments qui ont pu changer.
  useEffect(closeMenu, [view, editable, closeMenu]);

  useEffect(() => {
    latest.current = placed;
    setDisplayedPositions(placed ? positionsOf(placed.nodes) : {});
  }, [placed]);

  /** Dévie une flèche, ou la redresse avec un décalage nul. Le XML n'est pas touché. */
  const bendArrow = useCallback((edgeKey: string, bend: Position) => {
    if (!latest.current) {
      return;
    }
    // Les nœuds sont mémorisés avec elle, comme après le déplacement de l'un d'eux.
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
    { label: "Renommer…", action: () => sendOperation({ type: "renameState", key }) },
    { label: "Dupliquer…", action: () => sendOperation(duplicateRequest(key)) },
    {
      label: "Définir comme état initial",
      disabled: key === view.initialStateKey,
      action: () => sendOperation({ type: "setInitialState", key }),
    },
    { label: "Supprimer", action: () => sendOperation({ type: "deleteState", key }) },
    ...(marked.length === 2 && marked.includes(key)
      ? [
          {
            label: `Chemins de ${marked[0]} vers ${marked[1]}`,
            always: true,
            action: () => onOpenPaths(marked[0]!, marked[1]!),
          },
        ]
      : []),
    ...permissionItems(view, clipboard, key, targetsOf(marked, key), showRoles),
  ];

  const paneItems = (event: { clientX: number; clientY: number }): MenuItem[] => {
    const point = flow.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    // Le nouveau nœud est centré sur le clic.
    const position = point && {
      x: Math.round(point.x - NODE_SIZE.width / 2),
      y: Math.round(point.y - NODE_SIZE.height / 2),
    };
    return [
      { label: "Nouvel état…", action: () => sendOperation({ type: "createState", position }) },
      // Ne touche pas au XML : proposé même s'il est invalide.
      { label: "Réorganiser le graphe…", always: true, action: resetLayout },
    ];
  };

  /** Une flèche peut être lâchée n'importe où sur un état, y compris sa source. */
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
      // Le fantôme d'un état disparu prend sa place.
      for (const { key, missing, name } of view.ghosts) {
        if (missing === "state" && !Object.hasOwn(known.current, key) && Object.hasOwn(known.current, name)) {
          known.current = { ...known.current, [key]: known.current[name]! };
        }
      }
      let computed: Positions = {};
      let problem: string | undefined;
      // ELK n'est utile que s'il reste des nœuds sans position.
      if (keys.some((key) => !Object.hasOwn(known.current, key))) {
        try {
          computed = await layoutWithElk(view);
        } catch (error) {
          problem = `Disposition automatique impossible : ${String(error)}`;
        }
      }
      if (outdated) {
        return;
      }
      const sizes = Object.fromEntries(keys.map((key) => [key, NODE_SIZE]));
      const positions = placeNodes(known.current, computed, sizes);
      // En cas d'échec, les positions de secours ne sont pas retenues.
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
    // À l'image suivante : React Flow a alors les nouvelles positions.
    const frame = requestAnimationFrame(() => {
      refit.current = false;
      void flow.current?.fitView(FIT_VIEW);
    });
    return () => cancelAnimationFrame(frame);
  }, [shownSaved]);

  /** Cadre un état, ou les états qu'une transition relie, sans dépasser l'échelle 1. */
  const frame = useCallback((ref: EntityRef) => {
    const targets = latest.current ? graphTargets(latest.current.view, ref) : [];
    // Une transition sans flèche n'a rien à cadrer : la vue ne bouge pas.
    if (targets.length > 0) {
      void flow.current?.fitView({ nodes: targets.map((id) => ({ id })), maxZoom: 1, padding: "10%", duration: 300 });
    }
  }, []);

  const ready = placed !== undefined;
  useEffect(() => {
    if (!reveal || !ready) {
      return;
    }
    // Deux images plus tard : venu d'un autre onglet, le graphe a changé de largeur,
    // et React Flow ne l'a pas encore mesurée.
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

  // D'après la vue placée, comme les flèches. Les nœuds supprimés restent à part :
  // ils ne sont ni mémorisés, ni disposés par ELK, ni comptés.
  const overlay = useMemo(
    () => (shownView ? graphOverlay(shownView, changes) : null),
    // `shownSaved` : après une réorganisation, les nœuds supprimés sont replacés aussi.
    [shownView, changes, shownSaved],
  );
  const [removed, setRemoved] = useState<{ overlay: typeof overlay; nodes: GraphNode[] }>({
    overlay: null,
    nodes: [],
  });
  // Recalculés quand la vue, les différences ou la disposition changent, pas pendant un déplacement.
  // Pendant le rendu, et non après : le premier cadrage du graphe doit les compter.
  if (removed.overlay !== overlay) {
    const nodes = overlay ? removedNodes(overlay.nodes, overlay.edges, placed?.nodes ?? [], known.current) : [];
    setRemoved({
      overlay,
      // Les dimensions mesurées par React Flow sont gardées.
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
    // Tous les nœuds sont mémorisés : le dessin reste stable quand le graphe évolue.
    const positions = { ...positionsOf(placed.nodes), ...moved };
    known.current = { ...known.current, ...positions };
    postMessage({ type: "moveNodes", positions });
  };

  const from = paths?.from;
  const to = paths?.to;
  // D'après la vue placée : les flèches mises en évidence sont celles qui sont dessinées.
  const search = useMemo(
    () => (shownView && from !== undefined && to !== undefined ? findPaths(shownView, from, to) : null),
    [shownView, from, to],
  );
  // Sans aucun chemin, rien n'est estompé.
  const emphasis = useMemo(
    () => (search && search.distance !== null ? pathEmphasis(search, paths?.selected ?? null) : null),
    [search, paths?.selected],
  );

  // Échap quitte les chemins, sauf s'il sert à un menu, à un champ ou à la matrice.
  useEffect(() => {
    if (!search) {
      return;
    }
    const escape = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (
        event.key === "Escape" &&
        // Une case à cocher n'a rien à annuler : l'interrupteur des traductions garde le focus.
        !target.closest('input:not([type="checkbox"]), textarea, select') &&
        !container.current?.closest("[inert]") &&
        !document.querySelector(".context-menu, .role-prompt")
      ) {
        onPaths(null);
      }
    };
    // En capture : le menu contextuel est encore là quand on le cherche.
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [search, onPaths]);

  const nodes = useMemo(
    () =>
      placed?.nodes.map((node): GraphNode => {
        const selected = selection.kind === "state" && selection.key === node.id;
        // Un élément sélectionné reste lisible, même hors des chemins.
        const className = emphasis && !selected && !emphasis.states.has(node.id) ? "dimmed" : undefined;
        if (node.type === "ghost" && overlay?.deletedGhosts.has(node.id)) {
          return { ...node, selected, className, data: { ...node.data, deleted: true } };
        }
        if (node.type !== "state") {
          return { ...node, selected, className };
        }
        const alert = alertOf(problemsOf(problems, { kind: "state", key: node.id }));
        const endpoint = !search ? undefined : node.id === from ? "A" : node.id === to ? "B" : undefined;
        // Ici et non dans `nodesOf` : changer de libellés ne relance pas la disposition.
        const translation = graphLabel(translated, "state", node.id);
        const change = changes?.states[node.id];
        const data = { ...node.data, alert, marked: marked.includes(node.id), endpoint, translation, change } as const;
        return { ...node, selected, className, data };
      }),
    [placed?.nodes, selection, problems, marked, search, emphasis, from, to, translated, overlay, changes],
  );
  /** Avec les nœuds supprimés, estompés quand des chemins sont mis en évidence. */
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
      // Sans transition, il n'y a que l'état source à montrer.
      const ref: EntityRef =
        edge.transitionKey === null
          ? { kind: "state", key: edge.source }
          : { kind: "transition", key: edge.transitionKey };
      // Une transition partagée met toutes ses flèches en évidence.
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
      // Une transition introuvable n'a pas de titre : son identifiant reste.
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
            // Sans quoi le fond ouvrirait son propre menu.
            event.stopPropagation();
            const { transitionKey } = edge;
            openMenu(event, [
              ...(bent
                ? [{ label: "Redresser la flèche", always: true, action: () => bendArrow(edge.key, { x: 0, y: 0 }) }]
                : []),
              { label: "Supprimer la flèche", action: () => sendOperation({ type: "deleteExit", edge: edge.key }) },
              ...(transitionKey === null
                ? []
                : [
                    {
                      label: "Renommer la transition…",
                      action: () => sendOperation({ type: "renameTransition", key: transitionKey }),
                    },
                  ]),
            ]);
          },
        },
      };
    });
    // Après les autres : elles ne changent pas le rang des vraies flèches.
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
            ? "Transition supprimée depuis le dernier commit"
            : "Flèche supprimée depuis le dernier commit",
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

  // Une flèche attend que ses deux nœuds soient là.
  const ids = new Set(allNodes?.map(({ id }) => id));

  if (!allNodes || !edges) {
    return <div className="graph loading">Disposition en cours…</div>;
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
        // Une sélection de transition couvre plusieurs flèches : la touche Suppr serait ambiguë.
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        // Les flèches du clavier déplaceraient des nœuds sans que ce soit mémorisé.
        disableKeyboardA11y
      >
        <Background />
        <Controls showInteractive={false}>
          <ControlButton onClick={resetLayout} title="Réorganiser le graphe" aria-label="Réorganiser le graphe">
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

/** Trois nœuds disposés en arbre. React Flow remplit les icônes de ses boutons. */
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

/** Thème de React Flow, d'après la classe que VS Code pose sur `body`. */
function useColorMode(): ColorMode {
  const [mode, setMode] = useState(themeOfBody);
  useEffect(() => {
    const observer = new MutationObserver(() => setMode(themeOfBody()));
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return mode;
}
