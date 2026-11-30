import { type DragEvent, type MouseEvent, type ReactNode, useState } from "react";
import type { ChainDiff } from "../src/core/diff/types";
import type { DefinitionStatus, WorkflowsRequest } from "../src/core/protocol";
import type { TypeView } from "../src/core/view/workflowsView";
import { beforeText, ChangeMark } from "./ChangeMark";
import type { MenuItem, MenuState } from "./ContextMenu";
import { postMessage } from "./vscodeApi";

export const sendRequest = (request: WorkflowsRequest) => postMessage({ type: "workflowsOp", request });

export const openWorkflow = (workflowId: string) => postMessage({ type: "openWorkflow", workflowId });

/** Distingue un type glissé depuis cette vue de tout autre contenu. */
const MIME = "application/x-plone-type";

/** Le type que l'on glisse. */
export interface Dragged {
  key: string;
  /** Son workflow ; `null` : aucun. */
  from: string | null;
}

/** Ouvre le menu sous le bouton, ou au pointeur pour un clic droit. */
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
      aria-label={`Actions pour ${owner}`}
      aria-haspopup="menu"
      onClick={(event) => onMenu(event, items)}
    >
      ⋯
    </button>
  );
}

const ELSEWHERE = "Un workflow peut venir d'un autre profil ou d'un autre paquet.";

/** Des informations, pas des erreurs. `status` manque tant que la recherche n'est pas finie. */
export function WorkflowMarks({ declared, status }: { declared: boolean; status: DefinitionStatus | undefined }) {
  return (
    <>
      {!declared && (
        <span className="mark" title={`Aucun <object> de ce fichier ne le déclare. ${ELSEWHERE}`}>
          non déclaré
        </span>
      )}
      {status === "workspace" && (
        <span className="mark" title="Son definition.xml est ailleurs dans le dossier ouvert, pas à côté de ce fichier.">
          autre profil
        </span>
      )}
      {status === "missing" && (
        <span
          className="mark missing"
          title={`Aucun definition.xml trouvé à côté de ce fichier ni dans le dossier ouvert. ${ELSEWHERE}`}
        >
          introuvable
        </span>
      )}
    </>
  );
}

interface ChipProps {
  type: TypeView;
  /** `false` : le type ne se déplace pas (XML invalide, attributs, plusieurs workflows). */
  movable: boolean;
  editable: boolean;
  /** Retenu par le filtre. */
  match: boolean;
  /** Écrit ses workflows à côté : pour ceux qui en ont plusieurs. */
  detailed?: boolean;
  /** Différence avec le dernier commit. */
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
      label: "Changer de workflow…",
      disabled: !movable,
      action: () => sendRequest({ type: "moveType", key, from }),
    },
    { label: "Voir dans le XML", action: () => postMessage({ type: "revealChain", target: { kind: "type", key } }) },
    { label: "Supprimer le type…", disabled: !editable, action: () => sendRequest({ type: "removeType", key }) },
  ];
  const classes = [
    "type-chip",
    movable && "movable",
    match && "match",
    dragged?.key === key && "dragged",
    change && `change ${change.kind}`,
  ];
  const before = change?.before && [change.before.workflows.join(", ") || "aucun workflow", ...change.before.attributes];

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
      <span className="type-name">{typeId || <span className="empty">(type_id vide)</span>}</span>
      {detailed && <span className="type-detail">{workflows.join(", ")}</span>}
      {duplicate && (
        <span className="mark" title="Plusieurs <type> ont ce type_id.">
          en double
        </span>
      )}
      {attributes.length > 0 && (
        <span className="mark" title="L'effet de ces attributs n'est pas interprété : ce type se modifie dans le XML.">
          {attributes.join(" ")} (verrouillé)
        </span>
      )}
      <ActionsButton owner={typeId} items={items} onMenu={onMenu} />
    </li>
  );
}

/** Un type qui n'est plus là : ni menu ni déplacement. */
export function RemovedChip({ type, detailed }: { type: TypeView; detailed?: boolean }) {
  return (
    <li className="type-chip removed">
      <ChangeMark kind="deleted" />
      <span className="type-name removed-text">{type.typeId || "(type_id vide)"}</span>
      {detailed && <span className="type-detail removed-text">{type.workflows.join(", ")}</span>}
    </li>
  );
}

interface BlockProps {
  /** `undefined` : le bloc ne reçoit pas de type. `null` : « Sans workflow ». */
  target?: string | null;
  header: ReactNode;
  /** Pour retrouver le bloc d'un workflow. */
  workflowId?: string;
  highlighted?: boolean;
  /** Le workflow n'est plus cité par le fichier. */
  removed?: boolean;
  dragged: Dragged | null;
  onDrop: () => void;
  empty: string;
  children: ReactNode[];
}

/** Un bloc de types, sur lequel on peut en déposer un autre. */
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
  // Le bloc d'origine n'est pas une cible.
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
        // Passer sur un enfant du bloc n'en fait pas sortir.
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
        // La pastille change de bloc : son `dragend` pourrait ne pas arriver.
        onDrop();
      }}
    >
      {/* Pas un `<header>` : les styles de la barre du haut s'y appliqueraient. */}
      <div className="block-header">{header}</div>
      {children.length > 0 ? <ul>{children}</ul> : <p className="empty">{empty}</p>}
    </section>
  );
}
