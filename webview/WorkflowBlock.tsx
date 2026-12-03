import { type DragEvent, type MouseEvent, type ReactNode, useState } from "react";
import type { ChainDiff } from "../src/core/diff/types";
import type { DefinitionStatus, WorkflowsRequest } from "../src/core/protocol";
import type { TypeView } from "../src/core/view/workflowsView";
import { beforeText, ChangeMark } from "./ChangeMark";
import type { MenuItem, MenuState } from "./ContextMenu";
import { postMessage } from "./vscodeApi";

export const sendRequest = (request: WorkflowsRequest) => postMessage({ type: "workflowsOp", request });

export const openWorkflow = (workflowId: string) => postMessage({ type: "openWorkflow", workflowId });

/** Tells a type dragged from this view apart from any other content. */
const MIME = "application/x-plone-type";

/** The type being dragged. */
export interface Dragged {
  key: string;
  /** Its workflow; `null`: none. */
  from: string | null;
}

/** Opens the menu under the button, or at the pointer on a right click. */
export type OpenMenu = (event: MouseEvent<HTMLElement>, items: MenuItem[]) => void;

export const menuAt = (onMenu: (menu: MenuState) => void): OpenMenu =>
  (event, items) => {
    event.preventDefault();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const pointer = event.type === "contextmenu";
    onMenu({ x: pointer ? event.clientX : left, y: pointer ? event.clientY : bottom, items });
  };

export function ActionsButton({ owner, items, onMenu }: { owner: string; items: MenuItem[]; onMenu: OpenMenu }) {
  return (
    <button
      type="button"
      className="icon"
      title="Actions"
      aria-label={`Actions for ${owner}`}
      aria-haspopup="menu"
      onClick={(event) => onMenu(event, items)}
    >
      ⋯
    </button>
  );
}

const ELSEWHERE = "A workflow may come from another profile or another package.";

/** Information, not errors. `status` is missing until the search has ended. */
export function WorkflowMarks({ declared, status }: { declared: boolean; status: DefinitionStatus | undefined }) {
  return (
    <>
      {!declared && (
        <span className="mark" title={`No <object> of this file declares it. ${ELSEWHERE}`}>
          undeclared
        </span>
      )}
      {status === "workspace" && (
        <span className="mark" title="Its definition.xml is elsewhere in the open folder, not next to this file.">
          other profile
        </span>
      )}
      {status === "missing" && (
        <span
          className="mark missing"
          title={`No definition.xml found next to this file or in the open folder. ${ELSEWHERE}`}
        >
          not found
        </span>
      )}
    </>
  );
}

interface ChipProps {
  type: TypeView;
  /** `false`: the type cannot be moved (invalid XML, attributes, several workflows). */
  movable: boolean;
  editable: boolean;
  /** Kept by the filter. */
  match: boolean;
  /** Writes its workflows next to it: for those that have several. */
  detailed?: boolean;
  /** Difference with the last commit. */
  change?: ChainDiff;
  dragged: Dragged | null;
  onDrag: (dragged: Dragged | null) => void;
  onMenu: OpenMenu;
}

export function TypeChip({ type, movable, editable, match, detailed, change, dragged, onDrag, onMenu }: ChipProps) {
  const { key, typeId, workflows, attributes, duplicate } = type;
  const from = workflows[0] ?? null;
  const items: MenuItem[] = [
    {
      label: "Change workflow…",
      disabled: !movable,
      action: () => sendRequest({ type: "moveType", key, from }),
    },
    { label: "Show in the XML", action: () => postMessage({ type: "revealChain", target: { kind: "type", key } }) },
    { label: "Delete the type…", disabled: !editable, action: () => sendRequest({ type: "removeType", key }) },
  ];
  const classes = [
    "type-chip",
    movable && "movable",
    match && "match",
    dragged?.key === key && "dragged",
    change && `change ${change.kind}`,
  ];
  const before = change?.before && [change.before.workflows.join(", ") || "no workflow", ...change.before.attributes];

  return (
    <li
      className={classes.filter(Boolean).join(" ")}
      data-type={key}
      draggable={movable}
      onDragStart={(event) => {
        event.dataTransfer.setData(MIME, JSON.stringify({ key, from } satisfies Dragged));
        event.dataTransfer.effectAllowed = "move";
        onDrag({ key, from });
      }}
      onDragEnd={() => onDrag(null)}
      onContextMenu={(event) => onMenu(event, items)}
    >
      {change && <ChangeMark kind={change.kind} detail={before ? beforeText(before.join(" ")) : undefined} />}
      <span className="type-name">{typeId || <span className="empty">(empty type_id)</span>}</span>
      {detailed && <span className="type-detail">{workflows.join(", ")}</span>}
      {duplicate && (
        <span className="mark" title="Several <type> elements have this type_id.">
          duplicate
        </span>
      )}
      {attributes.length > 0 && (
        <span className="mark" title="The effect of these attributes is not interpreted: this type is edited in the XML.">
          {attributes.join(" ")} (locked)
        </span>
      )}
      <ActionsButton owner={typeId} items={items} onMenu={onMenu} />
    </li>
  );
}

/** A type that is no longer there: neither menu nor dragging. */
export function RemovedChip({ type, detailed }: { type: TypeView; detailed?: boolean }) {
  return (
    <li className="type-chip removed">
      <ChangeMark kind="deleted" />
      <span className="type-name removed-text">{type.typeId || "(empty type_id)"}</span>
      {detailed && <span className="type-detail removed-text">{type.workflows.join(", ")}</span>}
    </li>
  );
}

interface BlockProps {
  /** `undefined`: the block does not accept types. `null`: “No workflow”. */
  target?: string | null;
  header: ReactNode;
  /** To find the block of a workflow. */
  workflowId?: string;
  highlighted?: boolean;
  /** The file no longer references the workflow. */
  removed?: boolean;
  dragged: Dragged | null;
  onDrop: () => void;
  empty: string;
  children: ReactNode[];
}

/** A block of types, onto which another one can be dropped. */
export function Block({
  target,
  header,
  workflowId,
  highlighted,
  removed,
  dragged,
  onDrop,
  empty,
  children,
}: BlockProps) {
  const [over, setOver] = useState(false);
  // The original block is not a target.
  const accepts = (event: DragEvent) =>
    target !== undefined && dragged !== null && dragged.from !== target && event.dataTransfer.types.includes(MIME);
  const classes = [
    "workflow-block",
    dragged && target !== undefined && dragged.from !== target && "droppable",
    over && dragged && "over",
    highlighted && "highlighted",
    removed && "removed",
  ];
  const dragOver = (event: DragEvent) => {
    if (accepts(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(true);
    }
  };

  return (
    <section
      className={classes.filter(Boolean).join(" ")}
      data-workflow={workflowId}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={(event) => {
        // Moving over a child of the block does not leave it.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOver(false);
        }
      }}
      onDrop={(event) => {
        setOver(false);
        if (!accepts(event)) {
          return;
        }
        event.preventDefault();
        const { key, from } = JSON.parse(event.dataTransfer.getData(MIME)) as Dragged;
        sendRequest({ type: "assignType", key, from, to: target! });
        // The chip changes blocks: its `dragend` might not arrive.
        onDrop();
      }}
    >
      {/* Not a `<header>`: the top bar styles would apply to it. */}
      <div className="block-header">{header}</div>
      {children.length > 0 ? <ul>{children}</ul> : <p className="empty">{empty}</p>}
    </section>
  );
}
