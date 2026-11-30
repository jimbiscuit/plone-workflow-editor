import type { WorkflowDiff, WorkflowsDiff } from "./diff/types";
import type { TranslationsView } from "./i18n/translations";
import type { Operation } from "./edit/operations";
import type { WorkflowsOperation } from "./edit/workflowsOperations";
import type { Position, Positions } from "./layout/positions";
import type { ProblemView } from "./validate/rules";
import type { PermissionClipboard } from "./view/permissions";
import type { EntityRef, WorkflowView } from "./view/workflowView";
import type { WorkflowsView } from "./view/workflowsView";
import type { ViewType } from "./viewType";

/**
 * Une édition demandée par la webview. Quand il faut un identifiant, un choix ou
 * une confirmation, c'est l'extension qui les demande.
 */
export type OperationRequest =
  | Extract<
      Operation,
      {
        type:
          | "setWorkflow"
          | "setState"
          | "setTransition"
          | "setVariable"
          | "deleteVariable"
          | "deleteState"
          | "setInitialState"
          | "deleteTransition"
          | "deleteExit"
          | "setPermissionMaps"
          | "changePermissionMaps";
      }
    >
  /** Le nom est demandé par l'extension. */
  | { type: "addPermission" }
  /** L'identifiant est demandé par l'extension. */
  | { type: "createVariable" }
  | { type: "removePermission"; name: string }
  /** `position` : celle du futur nœud, si on la connaît. */
  | { type: "createState"; position?: Position }
  | { type: "duplicateState"; key: string; position?: Position }
  | { type: "renameState" | "renameTransition"; key: string }
  /** Une flèche tirée d'un état vers un autre (deux clés d'état). */
  | { type: "connect"; source: string; target: string };

/**
 * Une édition de `workflows.xml`. Les identifiants, les choix et les
 * confirmations sont demandés par l'extension.
 */
export type WorkflowsRequest =
  | Extract<WorkflowsOperation, { type: "assignType" | "setDefault" | "removeType" }>
  /** Le workflow d'arrivée est demandé. `from` : celui qu'a le type. */
  | { type: "moveType"; key: string; from: string | null }
  /** Sans `workflowId`, il est demandé aussi. */
  | { type: "addType"; workflowId?: string }
  /** Un `definition.xml` et sa déclaration. */
  | { type: "createWorkflow" };

/** Un endroit de `workflows.xml` à montrer. */
export type RevealTarget =
  | { kind: "default" }
  | { kind: "type"; key: string }
  | { kind: "declaration"; name: string };

/**
 * Où se trouve le `definition.xml` d'un workflow : à côté de `workflows.xml`,
 * ailleurs dans le dossier ouvert, ou nulle part.
 */
export type DefinitionStatus = "profile" | "workspace" | "missing";

export type WebviewToExtension =
  | { type: "ready" }
  | { type: "openAsXml" }
  /**
   * Positions de tous les nœuds affichés, après le déplacement d'un nœud ou d'une
   * capsule. Dans ce second cas, le décalage de la flèche s'y ajoute (`bendKey`) ;
   * `layout` et `nodePositions` portent aussi ces décalages.
   */
  | { type: "moveNodes"; positions: Positions }
  /** Oublier les positions et redisposer le graphe ; l'extension demande confirmation. */
  | { type: "resetLayout" }
  | { type: "revealInXml"; ref: EntityRef }
  /** Une des langues proposées ; le choix vaut pour tous les éditeurs. */
  | { type: "setLanguage"; language: string }
  | { type: "op"; request: OperationRequest }
  /** Remplace le presse-papiers des permissions, partagé entre les éditeurs. */
  | { type: "copy"; clipboard: PermissionClipboard }
  | { type: "workflowsOp"; request: WorkflowsRequest }
  /** Ouvre le workflow dans l'éditeur nodal. */
  | { type: "openWorkflow"; workflowId: string }
  /** Depuis une définition : ouvre `workflows.xml` sur le bloc du workflow. */
  | { type: "openWorkflows" }
  /** Montre `<default>`, un `<type>` ou une déclaration dans le XML. */
  | { type: "revealChain"; target: RevealTarget }
  /**
   * Un nouveau graphe est affiché (utilisé par les tests d'intégration). Pour
   * `workflows.xml` : le nombre de types et de workflows liés.
   */
  | { type: "rendered"; nodes: number; edges: number };

export type ExtensionToWebview =
  | { type: "init"; viewType: ViewType; fileName: string }
  | { type: "model"; view: WorkflowView }
  /** Les anomalies du dernier modèle ; suit chaque `model` et tout changement de réglage. */
  | { type: "diagnostics"; problems: ProblemView[] }
  /** Suit chaque `model` une fois les `.po` chargés, et tout changement de ceux-ci ou de la langue. */
  | { type: "translations"; translations: TranslationsView }
  | { type: "workflowsModel"; view: WorkflowsView }
  /**
   * Différences avec le dernier commit, `null` s'il n'y en a pas à montrer. Envoyées
   * quand elles changent : après un `model`, ou après un commit sans nouveau modèle.
   */
  | { type: "changes"; changes: WorkflowDiff | null }
  | { type: "workflowsChanges"; changes: WorkflowsDiff | null }
  /** Suit chaque `workflowsModel` et tout ajout ou retrait d'un `definition.xml`. */
  | { type: "definitions"; statuses: Record<string, DefinitionStatus> }
  /** Après une création, ou à l'arrivée depuis une définition : le bloc est amené à l'écran. */
  | { type: "showWorkflow"; workflowId: string }
  /** Le dernier `model` ou `workflowsModel` reçu reste affiché. */
  | { type: "parseError"; line: number; message: string }
  /**
   * Positions mémorisées ; vide en mode `auto`. `reset` : elles viennent d'être
   * oubliées, et le graphe redisposé est à recadrer.
   */
  | { type: "layout"; positions: Positions; reset?: true }
  /**
   * Précède le `model` d'une édition : `copies` (nouvelle clé → ancienne) puis
   * `positions` complètent les positions connues.
   */
  | { type: "nodePositions"; copies: Record<string, string>; positions: Positions }
  /** Suit le `model` d'une édition qui crée ou renomme une entité. */
  | { type: "select"; ref: EntityRef }
  /** Suit le `select` d'une variable créée : son bloc est ouvert et amené à l'écran. */
  | { type: "showVariable"; key: string }
  /** Après chaque copie, et à l'ouverture d'une webview s'il n'est pas vide. */
  | { type: "clipboard"; clipboard: PermissionClipboard };
