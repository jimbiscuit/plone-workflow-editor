import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  type InternalNode,
  type Node,
  type NodeProps,
  Position,
  useInternalNode,
  useReactFlow,
} from "@xyflow/react";
import { type MouseEvent, type PointerEvent, useRef, useState } from "react";
import type { EntityDiff, PresentKind } from "../src/core/diff/types";
import { edgePath, loopPath } from "../src/core/layout/edgePath";
import type { Box, Position as Point, Size } from "../src/core/layout/positions";
import { AlertIcon } from "./Alert";
import { CHANGE_LABELS, ChangeMark, EntityMark, renameText } from "./ChangeMark";
import type { Alert } from "./problems";
import type { GraphLabel } from "./translations";

/** En deçà, un geste sur une capsule est un clic, pas un déplacement. */
const MIN_BEND_DRAG = 3;
const STRAIGHT: Point = { x: 0, y: 0 };

/** Tailles fixes : ELK et le placement les connaissent sans mesurer le DOM. */
export const NODE_SIZE: Size = { width: 200, height: 54 };

export type StateNode = Node<
  {
    id: string;
    title: string;
    initial: boolean;
    duplicate: boolean;
    alert?: Alert | null;
    marked?: boolean;
    translation?: GraphLabel;
    /** Départ ou arrivée des chemins affichés. */
    endpoint?: "A" | "B";
    /** Différence avec le dernier commit. */
    change?: EntityDiff;
  },
  "state"
>;
/** La place d'une flèche dans les chemins affichés. */
export type Emphasis = "path-strong" | "on-path" | "dimmed";
/** `deleted` : l'élément manquant vient d'être supprimé. */
export type GhostNode = Node<{ missing: "state" | "transition"; name: string; deleted?: boolean }, "ghost">;
/** Un état du dernier commit que plus rien ne montre. Ne fait pas partie de la vue. */
export type RemovedNode = Node<{ kind: "state" | "ghost"; name: string }, "removed">;
export type GraphNode = StateNode | GhostNode | RemovedNode;

export type ArrowEdge = Edge<
  {
    /** L'identifiant de la transition. */
    label: string;
    translation?: GraphLabel;
    expression: string | null;
    broken: boolean;
    alert: Alert | null;
    /** Rang parmi les flèches de même source et de même cible. */
    rank: number;
    /** Répété ici : les libellés sont en HTML, hors de l'élément de la flèche. */
    emphasis?: Emphasis;
    change?: PresentKind;
    /** Pour une flèche supprimée : ce qu'en dit son infobulle. Elle n'a aucune action. */
    removed?: string;
    /** Décalage de la capsule, que la flèche suit. */
    bend?: Point;
    onBend: (bend: Point) => void;
    onPick: () => void;
    onMenu: (event: MouseEvent) => void;
  },
  "arrow"
>;

// Les flèches partent du bord des nœuds, mais React Flow exige des poignées.
const targetHandle = <Handle type="target" position={Position.Top} isConnectable={false} />;

function StateBox({ data, selected, isConnectable }: NodeProps<StateNode>) {
  const { change } = data;
  const classes = [
    "node",
    data.initial && "initial",
    selected && "selected",
    data.marked && "marked",
    change && `change ${change.kind}`,
  ]
    .filter(Boolean)
    .join(" ");
  const { translation } = data;
  const tooltip = [data.title ? `${data.id} : ${data.title}` : data.id];
  if (translation) {
    tooltip.push(translation.text === null ? "Traduction introuvable" : `Traduction : ${translation.text}`);
  }
  if (change) {
    tooltip.push(renameText(change) ?? CHANGE_LABELS[change.kind]);
  }
  return (
    <div className={classes} title={tooltip.join("\n")}>
      {targetHandle}
      {/* Visible au survol : on en tire une flèche vers un état. */}
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={isConnectable}
        title="Tirer vers un état pour créer une flèche"
      />
      {!translation ? (
        <>
          <span className="node-id">{data.id}</span>
          {data.title && data.title !== data.id && <span className="node-title">{data.title}</span>}
        </>
      ) : translation.text === null ? (
        <span className="node-id untranslated">{data.id}</span>
      ) : (
        <span className="node-translation">{translation.text}</span>
      )}
      {data.initial && <span className="badge initial-badge">initial</span>}
      {data.duplicate && <span className="badge duplicate-badge">doublon</span>}
      {data.endpoint && <span className="badge endpoint-badge">{data.endpoint}</span>}
      {data.alert && <AlertIcon alert={data.alert} className="node-alert" />}
      {change && <EntityMark diff={change} className="node-change" />}
    </div>
  );
}

function GhostBox({ data }: NodeProps<GhostNode>) {
  const missing = data.missing === "state" ? "État introuvable" : "Transition introuvable";
  const removed = data.missing === "state" ? "État supprimé" : "Transition supprimée";
  const what = data.deleted ? `${removed} (encore référencé${data.missing === "state" ? "" : "e"})` : missing;
  return (
    <div className={data.deleted ? "node ghost removed" : "node ghost"} title={`${what} : ${data.name}`}>
      {targetHandle}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
      <span className="node-id">{data.name}</span>
      <span className="node-title">{what}</span>
      {data.deleted && <ChangeMark kind="deleted" className="node-change" />}
    </div>
  );
}

function RemovedBox({ data }: NodeProps<RemovedNode>) {
  const what = data.kind === "state" ? "État supprimé" : "Cible introuvable supprimée";
  return (
    <div className="node removed" title={`${what} : ${data.name}`}>
      {targetHandle}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
      <span className="node-id removed-text">{data.name}</span>
      <span className="node-title">{what}</span>
      <ChangeMark kind="deleted" className="node-change" />
    </div>
  );
}

const boxOf = (node: InternalNode): Box => ({ ...node.internals.positionAbsolute, ...NODE_SIZE });

/**
 * Glissement d'une capsule. `preview` suit le pointeur ; `onBend` reçoit le
 * décalage au relâchement. `onClick` ignore le clic qui termine un glissement.
 */
function useBendDrag(bend: Point, onBend: (bend: Point) => void, onPick: () => void) {
  const { getZoom } = useReactFlow();
  const [preview, setPreview] = useState<Point>();
  const gesture = useRef<{ pointer: number; x: number; y: number; from: Point; to?: Point }>(undefined);
  const dragged = useRef(false);

  const cancel = () => {
    if (gesture.current) {
      gesture.current = undefined;
      dragged.current = false;
      setPreview(undefined);
    }
  };

  return {
    preview,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        dragged.current = false;
        gesture.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, from: bend };
      },
      onPointerMove: (event: PointerEvent) => {
        const current = gesture.current;
        if (current?.pointer !== event.pointerId) {
          return;
        }
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!dragged.current && Math.hypot(dx, dy) < MIN_BEND_DRAG) {
          return;
        }
        dragged.current = true;
        const zoom = getZoom();
        current.to = { x: Math.round(current.from.x + dx / zoom), y: Math.round(current.from.y + dy / zoom) };
        setPreview(current.to);
      },
      onPointerUp: (event: PointerEvent) => {
        const current = gesture.current;
        if (current?.pointer !== event.pointerId) {
          return;
        }
        gesture.current = undefined;
        setPreview(undefined);
        if (current.to) {
          onBend(current.to);
        }
      },
      onPointerCancel: cancel,
      // Après `pointerup`, le geste est déjà terminé.
      onLostPointerCapture: cancel,
      onClick: (event: MouseEvent) => {
        if (dragged.current) {
          dragged.current = false;
          // Sans quoi `onEdgeClick` sélectionnerait la transition.
          event.stopPropagation();
          return;
        }
        onPick();
      },
    },
  };
}

function Arrow({ source, target, data, selected, markerEnd }: EdgeProps<ArrowEdge>) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  const drag = useBendDrag(data?.bend ?? STRAIGHT, (bend) => data?.onBend(bend), () => data?.onPick());
  if (!from || !to || !data) {
    return null;
  }
  const bend = drag.preview ?? data.bend;
  const { path, label } =
    source === target
      ? loopPath(boxOf(from), data.rank, bend)
      : edgePath(boxOf(from), boxOf(to), data.rank, bend);
  const { translation } = data;
  const untranslated = translation?.text === null;
  const classes = [
    "edge-label",
    data.broken && "broken",
    selected && "selected",
    data.emphasis,
    drag.preview && "dragging",
    data.change && `change ${data.change}`,
  ]
    .filter(Boolean)
    .join(" ");
  const tooltip = [...(data.alert?.messages ?? []), data.expression ? `Guard : ${data.expression}` : data.label];
  if (translation?.text) {
    tooltip.unshift(`${data.label} : ${translation.text}`);
  }
  const position = { transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)` };

  if (data.removed) {
    return (
      <>
        <BaseEdge path={path} markerEnd={markerEnd} />
        <EdgeLabelRenderer>
          <span
            className={`edge-label removed ${data.emphasis ?? ""} nodrag nopan`}
            style={position}
            title={`${data.removed}\n${data.label}`}
          >
            <ChangeMark kind="deleted" />
            <span className="removed-text">{data.label}</span>
          </span>
        </EdgeLabelRenderer>
      </>
    );
  }

  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} />
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`${classes} nodrag nopan`}
          style={position}
          title={tooltip.join("\n")}
          {...drag.handlers}
          onContextMenu={data.onMenu}
        >
          {data.expression && (
            <span className="guard-icon" aria-label="guard avec expression">
              ƒ
            </span>
          )}
          <span className={untranslated ? "edge-text untranslated" : "edge-text"}>
            {translation?.text ?? data.label}
          </span>
          {data.alert && <AlertIcon alert={data.alert} className="edge-alert" />}
          {data.change && <ChangeMark kind={data.change} className="edge-change" />}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export const nodeTypes = { state: StateBox, ghost: GhostBox, removed: RemovedBox };
export const edgeTypes = { arrow: Arrow };
