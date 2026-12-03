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
 * An edit requested by the webview. When an id, a choice or a confirmation is
 * needed, the extension asks for it.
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
  /** The name is asked by the extension. */
  | { type: "addPermission" }
  /** The id is asked by the extension. */
  | { type: "createVariable" }
  | { type: "removePermission"; name: string }
  /** `position`: that of the future node, if known. */
  | { type: "createState"; position?: Position }
  | { type: "duplicateState"; key: string; position?: Position }
  | { type: "renameState" | "renameTransition"; key: string }
  /** An arrow drawn from one state to another (two state keys). */
  | { type: "connect"; source: string; target: string };

/**
 * An edit of `workflows.xml`. Ids, choices and confirmations are asked by the
 * extension.
 */
export type WorkflowsRequest =
  | Extract<WorkflowsOperation, { type: "assignType" | "setDefault" | "removeType" }>
  /** The destination workflow is asked. `from`: the one the type has. */
  | { type: "moveType"; key: string; from: string | null }
  /** Without `workflowId`, it is asked too. */
  | { type: "addType"; workflowId?: string }
  /** A `definition.xml` and its declaration. */
  | { type: "createWorkflow" }
  /** The declaration and the folder of the `definition.xml`. */
  | { type: "deleteWorkflow"; workflowId: string };

/** A place of `workflows.xml` to show. */
export type RevealTarget =
  | { kind: "default" }
  | { kind: "type"; key: string }
  | { kind: "declaration"; name: string };

/**
 * Where the `definition.xml` of a workflow is: next to `workflows.xml`,
 * elsewhere in the open folder, or nowhere.
 */
export type DefinitionStatus = "profile" | "workspace" | "missing";

export type WebviewToExtension =
  | { type: "ready" }
  | { type: "openAsXml" }
  /**
   * Positions of all displayed nodes, after a node or a capsule has been moved. In
   * the latter case, the offset of the arrow is added to them (`bendKey`);
   * `layout` and `nodePositions` also carry these offsets.
   */
  | { type: "moveNodes"; positions: Positions }
  /** Forget the positions and lay out the graph again; the extension asks for confirmation. */
  | { type: "resetLayout" }
  | { type: "revealInXml"; ref: EntityRef }
  /** One of the offered languages; the choice applies to all editors. */
  | { type: "setLanguage"; language: string }
  | { type: "op"; request: OperationRequest }
  /** Replaces the permission clipboard, shared between editors. */
  | { type: "copy"; clipboard: PermissionClipboard }
  | { type: "workflowsOp"; request: WorkflowsRequest }
  /** Opens the workflow in the node editor. */
  | { type: "openWorkflow"; workflowId: string }
  /** From a definition: opens `workflows.xml` on the block of the workflow. */
  | { type: "openWorkflows" }
  /** Shows `<default>`, a `<type>` or a declaration in the XML. */
  | { type: "revealChain"; target: RevealTarget }
  /**
   * A new graph is displayed (used by the integration tests). For `workflows.xml`:
   * the number of types and of bound workflows.
   */
  | { type: "rendered"; nodes: number; edges: number };

export type ExtensionToWebview =
  | { type: "init"; viewType: ViewType; fileName: string }
  | { type: "model"; view: WorkflowView }
  /** The problems of the last model; follows each `model` and each setting change. */
  | { type: "diagnostics"; problems: ProblemView[] }
  /** Follows each `model` once the `.po` are loaded, and each change of them or of the language. */
  | { type: "translations"; translations: TranslationsView }
  | { type: "workflowsModel"; view: WorkflowsView }
  /**
   * Differences with the last commit, `null` if there are none to show. Sent when
   * they change: after a `model`, or after a commit without a new model.
   */
  | { type: "changes"; changes: WorkflowDiff | null }
  | { type: "workflowsChanges"; changes: WorkflowsDiff | null }
  /** Follows each `workflowsModel` and each addition or removal of a `definition.xml`. */
  | { type: "definitions"; statuses: Record<string, DefinitionStatus> }
  /** After a creation, or when arriving from a definition: the block is brought on screen. */
  | { type: "showWorkflow"; workflowId: string }
  /** The last `model` or `workflowsModel` received stays displayed. */
  | { type: "parseError"; line: number; message: string }
  /**
   * Stored positions; empty in `auto` mode. `reset`: they have just been
   * forgotten, and the graph laid out again is to be reframed.
   */
  | { type: "layout"; positions: Positions; reset?: true }
  /**
   * Precedes the `model` of an edit: `copies` (new key → old one) then `positions`
   * complete the known positions.
   */
  | { type: "nodePositions"; copies: Record<string, string>; positions: Positions }
  /** Follows the `model` of an edit that creates or renames an entity. */
  | { type: "select"; ref: EntityRef }
  /** Follows the `select` of a created variable: its block is opened and brought on screen. */
  | { type: "showVariable"; key: string }
  /** After each copy, and when a webview opens if it is not empty. */
  | { type: "clipboard"; clipboard: PermissionClipboard };
