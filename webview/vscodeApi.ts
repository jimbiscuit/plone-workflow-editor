import type { ExtensionToWebview, WebviewToExtension } from "../src/core/protocol";
import type { MatrixFilter } from "../src/core/view/permissions";
import type { ProblemsQuery } from "../src/core/view/problemsTable";
import type { EntityRef } from "../src/core/view/workflowView";

/** Kept by VS Code when the webview is hidden, then recreated. */
export interface PersistedState {
  selection?: EntityRef;
  tab?: "graph" | "matrix" | "problems";
  /** Filters and grouping of the problems table. */
  problemsQuery?: ProblemsQuery;
  matrixMode?: "all" | "state";
  /** The permissions and states shown by the matrix. */
  matrixFilter?: MatrixFilter;
  /** The state shown by the role grid. */
  roleState?: string;
  /** The graph writes translations instead of ids. */
  showTranslations?: boolean;
  viewport?: { x: number; y: number; zoom: number };
  /** `workflows.xml` view. */
  filter?: string;
  scroll?: number;
}

// `acquireVsCodeApi` can only be called once per webview.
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
