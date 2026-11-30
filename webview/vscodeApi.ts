import type { ExtensionToWebview, WebviewToExtension } from "../src/core/protocol";
import type { MatrixFilter } from "../src/core/view/permissions";
import type { ProblemsQuery } from "../src/core/view/problemsTable";
import type { EntityRef } from "../src/core/view/workflowView";

/** Conservé par VS Code quand la webview est masquée, puis recréée. */
export interface PersistedState {
  selection?: EntityRef;
  tab?: "graph" | "matrix" | "problems";
  /** Filtres et regroupement du tableau des erreurs. */
  problemsQuery?: ProblemsQuery;
  matrixMode?: "all" | "state";
  /** Les permissions et les états que montre la matrice. */
  matrixFilter?: MatrixFilter;
  /** L'état que montre la grille des rôles. */
  roleState?: string;
  /** Le graphe écrit les traductions à la place des identifiants. */
  showTranslations?: boolean;
  viewport?: { x: number; y: number; zoom: number };
  /** Vue de `workflows.xml`. */
  filter?: string;
  scroll?: number;
}

// `acquireVsCodeApi` ne peut être appelée qu'une fois par webview.
const api = acquireVsCodeApi<PersistedState>();

export function postMessage(message: WebviewToExtension): void {
  api.postMessage(message);
}

export function onMessage(listener: (message: ExtensionToWebview) => void): () => void {
  const handler = (event: MessageEvent<ExtensionToWebview>) => listener(event.data);
  window.addEventListener("message", handler);
  return () => window.removeEventListener("message", handler);
}

export const persistedState = (): PersistedState => api.getState() ?? {};

export function persist(change: PersistedState): void {
  api.setState({ ...persistedState(), ...change });
}
