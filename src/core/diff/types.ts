// Differences between the last committed version and the current text. Serializable:
// the extension computes them, the webview displays them. Deleted elements stay
// here, apart: adding them to the view would distort paths, lists and the matrix.

import type { MapValue } from "../edit/permissions";
import type { StateView, TransitionView, VariableView } from "../view/workflowView";
import type { ChainView, TypeView } from "../view/workflowsView";

export type ChangeKind = "added" | "modified" | "deleted";
/** The status of an element that is still present. */
export type PresentKind = Exclude<ChangeKind, "deleted">;

export interface ListDiff {
  added: string[];
  removed: string[];
}

/** Unmanaged elements (`raw`): they can only be added or removed. */
export interface RawDiff {
  /** Index in the `raw` of the view. */
  added: number[];
  /** Excerpts of the committed version. */
  removed: string[];
}

/** An added element is only marked as a whole: the rest is then empty. */
export interface EntityDiff {
  kind: PresentKind;
  /** Modified field (`title`, `action.url`, `guard.expression`…) → committed value. */
  fields: Record<string, string>;
  /** Lists compared as sets: `guard.roles`… */
  lists: Record<string, ListDiff>;
  raw: RawDiff;
  guardRaw: RawDiff;
  /** Committed id, if the element has only been renamed. */
  renamedFrom: string | null;
}

/** A permission of a state. */
export interface CellDiff {
  stateKey: string;
  permission: string;
  kind: ChangeKind;
  /** The committed map, or `null` without a map. */
  before: MapValue | null;
}

export interface Deleted<T> {
  item: T;
  /** Current key of the closest preceding element still present: where to display it. */
  after: string | null;
}

export interface DeletedEntity<T> extends Deleted<T> {
  /** Committed key. */
  key: string;
}

/** One end of a deleted arrow, designated without relying on ghost node keys. */
export type NodeRef =
  | { kind: "state"; key: string; id: string }
  | { kind: "ghost"; missing: "state" | "transition"; name: string };

export interface DeletedEdge {
  key: string;
  source: NodeRef;
  target: NodeRef;
  transitionId: string;
}

export interface WorkflowDiff {
  /** Workflow properties, managed permissions, variables and unmanaged elements. */
  workflow: EntityDiff | null;
  permissions: {
    /** Names of the added managed permissions. */
    added: string[];
    deleted: Deleted<string>[];
  };
  /** Indexed by the keys of the current view. */
  states: Record<string, EntityDiff>;
  transitions: Record<string, EntityDiff>;
  variables: Record<string, EntityDiff>;
  edges: Record<string, PresentKind>;
  /** Indexed by `cellKey`. Nothing for an added state. */
  cells: Record<string, CellDiff>;
  deleted: {
    states: DeletedEntity<StateView>[];
    /** `orphan`: at the commit, no arrow showed it. */
    transitions: (DeletedEntity<TransitionView> & { orphan: boolean })[];
    variables: DeletedEntity<VariableView>[];
    edges: DeletedEdge[];
    /** Matrix rows that no longer exist. */
    rows: Deleted<string>[];
  };
}

export interface ChainDiff {
  kind: PresentKind;
  /** The committed chain; `null` for an addition. */
  before: ChainView | null;
}

export interface WorkflowsDiff {
  /** By name of declared `<object>`. */
  declarations: Record<string, PresentKind>;
  deletedDeclarations: string[];
  /** By type key. */
  types: Record<string, ChainDiff>;
  deletedTypes: TypeView[];
  defaultChain: { kind: ChangeKind; before: ChainView | null } | null;
}

export const cellKey = (stateKey: string, permission: string): string => JSON.stringify([stateKey, permission]);
