import * as vscode from "vscode";
import { idError, type IdKind, impact, type Operation, OperationError, planOperation } from "../core/edit/operations";
import { hasRemovableMaps, permissionError, statesLacking } from "../core/edit/permissions";
import type { TextEdit } from "../core/edit/primitives";
import { bendKey, type Positions } from "../core/layout/positions";
import { buildWorkflow, type Transition, type Workflow } from "../core/model/dcworkflow";
import type { OperationRequest } from "../core/protocol";
import { type EntityRef, findState, findTransition, findVariable, transitionKeys } from "../core/view/workflowView";
import { hasMixedLineEndings } from "../core/xml/entities";
import { XmlError } from "../core/xml/errors";
import { parseXml } from "../core/xml/tree";

export interface Choice<T> {
  label: string;
  description?: string;
  value: T;
}

/** Les échanges avec l'utilisateur, remplacés dans les tests d'intégration. */
export interface Prompts {
  /** `undefined` si la saisie est abandonnée. */
  input(title: string, value: string, validate: (value: string) => string | undefined): Thenable<string | undefined>;
  pick<T>(title: string, choices: Choice<T>[]): Thenable<T | undefined>;
  /** Fenêtre modale ; vrai si l'utilisateur choisit `action`. */
  confirm(message: string, detail: string, action: string): Thenable<boolean>;
  /** Fenêtre modale à plusieurs actions ; `undefined` si l'utilisateur annule. */
  choose<T extends string>(message: string, detail: string, actions: T[]): Thenable<T | undefined>;
  info(message: string): void;
  error(message: string): void;
}

export const vscodePrompts: Prompts = {
  input: (title, value, validateInput) =>
    vscode.window.showInputBox({ title, value, validateInput, ignoreFocusOut: true }),
  pick: async (title, choices) =>
    (await vscode.window.showQuickPick(choices, { title, matchOnDescription: true }))?.value,
  confirm: async (message, detail, action) =>
    (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action,
  choose: <T extends string>(message: string, detail: string, actions: T[]) =>
    vscode.window.showWarningMessage<T>(message, { modal: true, detail }, ...actions),
  info: (message) => void vscode.window.showInformationMessage(message),
  error: (message) => void vscode.window.showErrorMessage(message),
};

/** Ce qu'une édition change pour l'affichage. */
export interface Outcome {
  /** Positions à copier : nouvelle clé → ancienne, pour les nœuds et les décalages des flèches. */
  copies: Record<string, string>;
  /** Positions des nœuds créés. */
  positions: Positions;
  /** Entité à sélectionner. */
  select?: EntityRef;
  /** Variable dont le bloc est à ouvrir ; absent hors d'une création. */
  showVariable?: string;
}

/** Ce qu'il faut pour écrire dans un document, quel que soit l'éditeur. */
export interface EditContext {
  prompts: Prompts;
  /** Documents (URI) dont le risque lié aux fins de ligne a été accepté. */
  acceptedLineEndings: Set<string>;
}

export interface OperationContext extends EditContext {
  /** Appelé juste avant d'écrire : le message qu'il envoie précède le nouveau modèle. */
  beforeApply?: (outcome: Outcome) => Thenable<unknown>;
}

/**
 * Exécute une édition demandée : saisies et confirmations, puis un seul
 * `WorkspaceEdit` calculé sur le texte du moment. Ne sauvegarde jamais.
 * Renvoie `undefined` si rien n'a pu ou dû être fait.
 */
export async function runOperation(
  document: vscode.TextDocument,
  request: OperationRequest,
  context: OperationContext,
): Promise<Outcome | undefined> {
  const { prompts } = context;
  try {
    const model = read(document);
    if (!(await acceptLineEndings(document, context))) {
      return undefined;
    }
    const operation = await complete(model, request, prompts);
    if (!operation) {
      return undefined;
    }

    // Le XML a pu changer pendant les saisies : tout est recalculé sur le texte courant.
    const parsed = parseXml(document.getText());
    const workflow = buildWorkflow(parsed);
    if (impact(workflow, operation) !== impact(model, operation)) {
      throw new OperationError("Le XML a changé pendant la confirmation. Recommencez.");
    }
    const plan = planOperation(parsed, workflow, operation);
    const position = "position" in request ? request.position : undefined;
    const created = operation.type === "createState" || operation.type === "duplicateState";
    const outcome: Outcome = {
      copies: { ...plan.nodeKeys, ...bendCopies(plan.edgeKeys ?? {}) },
      positions: created && position ? { [operation.id]: position } : {},
      select: plan.select,
      ...(plan.showVariable === undefined ? {} : { showVariable: plan.showVariable }),
    };
    if (plan.edits.length > 0) {
      await context.beforeApply?.(outcome);
      await applyToDocument(document, plan.edits);
    }
    if (plan.notice) {
      prompts.info(plan.notice);
    }
    return outcome;
  } catch (error) {
    reportFailure(error, prompts, "le graphe");
    return undefined;
  }
}

/** Pourquoi une édition n'a pas eu lieu. `surface` : ce que montre l'éditeur. */
export function reportFailure(error: unknown, prompts: Prompts, surface: string): void {
  if (error instanceof XmlError) {
    prompts.error(`XML invalide ligne ${error.line} : corrigez-le avant de modifier ${surface}. ${error.message}`);
    return;
  }
  // Les refus des primitives (commentaire qui serait perdu…) ont un message lisible.
  if (!(error instanceof OperationError)) {
    console.error(error);
  }
  prompts.error(`Modification impossible : ${error instanceof Error ? error.message : String(error)}`);
}

const bendCopies = (edgeKeys: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(edgeKeys).map(([key, from]) => [bendKey(key), bendKey(from)]));

const read = (document: vscode.TextDocument): Workflow => buildWorkflow(parseXml(document.getText()));

/** Un seul `WorkspaceEdit` : une action s'annule d'un coup. */
export async function applyToDocument(document: vscode.TextDocument, edits: TextEdit[]): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  for (const { start, end, newText } of edits) {
    edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), newText);
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new OperationError("VS Code a refusé la modification (fichier en lecture seule ?).");
  }
}

/**
 * VS Code uniformise les fins de ligne mélangées dès l'ouverture : toute
 * sauvegarde changerait alors d'autres lignes. On le compare au fichier du
 * disque et on avertit avant la première édition.
 */
export async function acceptLineEndings(document: vscode.TextDocument, context: EditContext): Promise<boolean> {
  const id = document.uri.toString();
  if (context.acceptedLineEndings.has(id)) {
    return true;
  }
  let text: string;
  try {
    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(document.uri));
  } catch {
    // Document sans fichier à relire : rien à comparer.
    return true;
  }
  if (!hasMixedLineEndings(text)) {
    return true;
  }
  const accepted = await context.prompts.confirm(
    "Ce fichier mélange plusieurs fins de ligne.",
    "VS Code les uniformise : en sauvegardant, des lignes que vous n'avez pas modifiées changeront aussi.",
    "Modifier quand même",
  );
  if (accepted) {
    context.acceptedLineEndings.add(id);
  }
  return accepted;
}

const gone = (): never => {
  throw new OperationError("Cet élément n'existe plus dans le XML.");
};

/** Demande ce qui manque à la requête. `undefined` : l'utilisateur renonce. */
async function complete(
  workflow: Workflow,
  request: OperationRequest,
  prompts: Prompts,
): Promise<Operation | undefined> {
  const askId = (kind: IdKind, title: string, value: string, currentId?: string) =>
    prompts.input(title, value, (id) => idError(workflow, kind, id, currentId));

  switch (request.type) {
    case "createState": {
      const id = await askId("state", "Identifiant du nouvel état", "");
      return id === undefined ? undefined : { type: "createState", id };
    }
    case "duplicateState": {
      const state = findState(workflow, request.key) ?? gone();
      const id = await askId("state", `Dupliquer l'état « ${state.id} » : nouvel identifiant`, `${state.id}_copy`);
      return id === undefined ? undefined : { type: "duplicateState", key: request.key, id };
    }
    case "renameState": {
      const state = findState(workflow, request.key) ?? gone();
      const id = await askId("state", `Renommer l'état « ${state.id} »`, state.id, state.id);
      return id === undefined ? undefined : { type: "renameState", key: request.key, id };
    }
    case "renameTransition": {
      const transition = findTransition(workflow, request.key) ?? gone();
      const id = await askId("transition", `Renommer la transition « ${transition.id} »`, transition.id, transition.id);
      return id === undefined ? undefined : { type: "renameTransition", key: request.key, id };
    }
    case "deleteState":
    case "deleteTransition": {
      const detail = impact(workflow, request);
      if (detail === null) {
        return request;
      }
      const find = request.type === "deleteState" ? findState : findTransition;
      const { id } = find(workflow, request.key) ?? gone();
      const what = request.type === "deleteState" ? "l'état" : "la transition";
      return (await prompts.confirm(`Supprimer ${what} « ${id} » ?`, detail, "Supprimer")) ? request : undefined;
    }
    case "createVariable": {
      const id = await askId("variable", "Identifiant de la nouvelle variable", "");
      return id === undefined ? undefined : { type: "createVariable", id };
    }
    case "deleteVariable": {
      const { id } = findVariable(workflow, request.key) ?? gone();
      const message = `Supprimer la variable « ${id} » ?`;
      return (await prompts.confirm(message, impact(workflow, request)!, "Supprimer")) ? request : undefined;
    }
    case "connect":
      return connect(workflow, request.source, request.target, prompts);
    case "addPermission":
      return addPermission(workflow, prompts);
    case "removePermission":
      return removePermission(workflow, request.name, prompts);
    default:
      return request;
  }
}

/** Le nom, puis la proposition de créer les maps correspondantes. */
async function addPermission(workflow: Workflow, prompts: Prompts): Promise<Operation | undefined> {
  const name = (
    await prompts.input("Nouvelle permission gérée", "", (value) => permissionError(workflow, value))
  )?.trim();
  if (name === undefined) {
    return undefined;
  }
  const lacking = statesLacking(workflow, name).length;
  if (lacking === 0) {
    return { type: "addPermission", name, createMaps: false };
  }
  const create = "Créer les maps";
  const choice = await prompts.choose(
    `Créer aussi les permission-maps de « ${name} » ?`,
    `États sans permission-map pour elle : ${lacking}. Les maps créées (acquired="True", sans rôle) ne changent pas le comportement du workflow.`,
    [create, "Permission seule"],
  );
  return choice === undefined ? undefined : { type: "addPermission", name, createMaps: choice === create };
}

async function removePermission(workflow: Workflow, name: string, prompts: Prompts): Promise<Operation | undefined> {
  if (!workflow.permissions.some(({ value }) => value === name)) {
    return gone();
  }
  const operation = { type: "removePermission", name, removeMaps: false } as const;
  const detail = impact(workflow, operation)!;
  const message = `Supprimer la permission « ${name} » ?`;
  if (!hasRemovableMaps(workflow, name)) {
    return (await prompts.confirm(message, detail, "Supprimer")) ? operation : undefined;
  }
  const withMaps = "Supprimer aussi les maps";
  const choice = await prompts.choose(message, detail, [withMaps, "Permission seule"]);
  return choice === undefined ? undefined : { ...operation, removeMaps: choice === withMaps };
}

/** Réutiliser une transition qui mène à la cible, ou en créer une. */
async function connect(
  workflow: Workflow,
  source: string,
  target: string,
  prompts: Prompts,
): Promise<Operation | undefined> {
  const from = findState(workflow, source) ?? gone();
  const to = findState(workflow, target) ?? gone();
  if (workflow.states.find(({ id }) => id === to.id) !== to) {
    throw new OperationError(`« ${to.id} » est en double : une flèche mènerait à sa première occurrence.`);
  }

  const keys = transitionKeys(workflow);
  // Une transition sans `new_state` reste dans son état : elle convient à une boucle.
  const leadsThere = ({ newState }: Transition) => newState === to.id || (newState === "" && from === to);
  const reusable = workflow.transitions
    .map((transition, index) => ({ transition, key: keys[index]! }))
    .filter(
      ({ transition }) =>
        leadsThere(transition) &&
        workflow.transitions.find(({ id }) => id === transition.id) === transition &&
        !from.exitTransitions.some(({ transitionId }) => transitionId === transition.id),
    );

  let transitionKey: string | null = null;
  if (reusable.length > 0) {
    const chosen = await prompts.pick<{ key: string | null }>(`Flèche de « ${from.id} » vers « ${to.id} »`, [
      ...reusable.map(({ transition, key }) => ({
        label: transition.id,
        description: transition.title === transition.id ? "" : transition.title,
        value: { key },
      })),
      { label: "$(add) Créer une transition…", value: { key: null } },
    ]);
    if (!chosen) {
      return undefined;
    }
    transitionKey = chosen.key;
  }
  if (transitionKey !== null) {
    return { type: "addExit", source, transitionKey };
  }
  const id = await prompts.input(`Nouvelle transition de « ${from.id} » vers « ${to.id} »`, "", (value) =>
    idError(workflow, "transition", value),
  );
  return id === undefined ? undefined : { type: "createTransition", source, target, id };
}
