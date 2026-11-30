export const DEFINITION_VIEW_TYPE = "ploneWorkflow.definition";
export const WORKFLOWS_VIEW_TYPE = "ploneWorkflow.workflows";

export type ViewType = typeof DEFINITION_VIEW_TYPE | typeof WORKFLOWS_VIEW_TYPE;

/**
 * Éditeur à utiliser pour un fichier, ou `undefined` si aucun ne convient.
 * Suit les `filenamePattern` de package.json, que VS Code compare sans tenir
 * compte de la casse.
 */
export function viewTypeForPath(path: string): ViewType | undefined {
  const segments = path.toLowerCase().split(/[\\/]/);
  const fileName = segments.at(-1);

  if (fileName === "workflows.xml") {
    return WORKFLOWS_VIEW_TYPE;
  }
  if (fileName === "definition.xml" && segments.at(-3) === "workflows" && segments.at(-2)) {
    return DEFINITION_VIEW_TYPE;
  }
  return undefined;
}
