// Différences entre la version du dernier commit et le texte courant. Sérialisable :
// l'extension les calcule, la webview les affiche. Les éléments supprimés restent
// ici, à part : les ajouter à la vue fausserait les chemins, les listes et la matrice.

import type { MapValue } from "../edit/permissions";
import type { StateView, TransitionView, VariableView } from "../view/workflowView";
import type { ChainView, TypeView } from "../view/workflowsView";

export type ChangeKind = "added" | "modified" | "deleted";
/** L'état d'un élément encore présent. */
export type PresentKind = Exclude<ChangeKind, "deleted">;

export interface ListDiff {
  added: string[];
  removed: string[];
}

/** Éléments non gérés (`raw`) : ils ne sont qu'ajoutés ou retirés. */
export interface RawDiff {
  /** Index dans le `raw` de la vue. */
  added: number[];
  /** Extraits de la version du commit. */
  removed: string[];
}

/** Un élément ajouté n'est marqué que dans son ensemble : le reste est alors vide. */
export interface EntityDiff {
  kind: PresentKind;
  /** Champ modifié (`title`, `action.url`, `guard.expression`…) → valeur au commit. */
  fields: Record<string, string>;
  /** Listes comparées comme des ensembles : `guard.roles`… */
  lists: Record<string, ListDiff>;
  raw: RawDiff;
  guardRaw: RawDiff;
  /** Identifiant au commit, si l'élément a seulement été renommé. */
  renamedFrom: string | null;
}

/** Une permission d'un état. */
export interface CellDiff {
  stateKey: string;
  permission: string;
  kind: ChangeKind;
  /** La map au commit, ou `null` sans map. */
  before: MapValue | null;
}

export interface Deleted<T> {
  item: T;
  /** Clé courante du plus proche élément précédent encore présent : là où l'afficher. */
  after: string | null;
}

export interface DeletedEntity<T> extends Deleted<T> {
  /** Clé au commit. */
  key: string;
}

/** Un bout de flèche supprimée, désigné sans dépendre des clés de nœuds fantômes. */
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
  /** Propriétés du workflow, permissions gérées, variables et éléments non gérés. */
  workflow: EntityDiff | null;
  permissions: {
    /** Noms des permissions gérées ajoutées. */
    added: string[];
    deleted: Deleted<string>[];
  };
  /** Indexés par les clés de la vue courante. */
  states: Record<string, EntityDiff>;
  transitions: Record<string, EntityDiff>;
  variables: Record<string, EntityDiff>;
  edges: Record<string, PresentKind>;
  /** Indexées par `cellKey`. Rien pour un état ajouté. */
  cells: Record<string, CellDiff>;
  deleted: {
    states: DeletedEntity<StateView>[];
    /** `orphan` : au commit, aucune flèche ne la montrait. */
    transitions: (DeletedEntity<TransitionView> & { orphan: boolean })[];
    variables: DeletedEntity<VariableView>[];
    edges: DeletedEdge[];
    /** Lignes de la matrice qui n'existent plus. */
    rows: Deleted<string>[];
  };
}

export interface ChainDiff {
  kind: PresentKind;
  /** La chaîne au commit ; `null` pour un ajout. */
  before: ChainView | null;
}

export interface WorkflowsDiff {
  /** Par nom d'`<object>` déclaré. */
  declarations: Record<string, PresentKind>;
  deletedDeclarations: string[];
  /** Par clé de type. */
  types: Record<string, ChainDiff>;
  deletedTypes: TypeView[];
  defaultChain: { kind: ChangeKind; before: ChainView | null } | null;
}

export const cellKey = (stateKey: string, permission: string): string => JSON.stringify([stateKey, permission]);
