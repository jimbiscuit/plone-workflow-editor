import {
  type ExitTransition,
  type Guard,
  isBlank,
  type State,
  type Transition,
  type Variable,
  type Workflow,
} from "../model/dcworkflow";
import { attributeValue, type Element, lineStartOf, type XmlDocument } from "../xml/tree";
import { uniqueKeys } from "./keys";

// Ce que la webview affiche. Sérialisable en JSON et sans `Element` : les `source`
// du modèle enverraient plusieurs fois l'arbre XML.

export interface GuardView {
  permissions: string[];
  roles: string[];
  groups: string[];
  expression: string | null;
  /** Extraits du texte source, comme tous les champs `raw`. */
  raw: string[];
}

export interface PermissionMapView {
  name: string;
  acquired: boolean;
  roles: string[];
  raw: string[];
}

export interface StateView {
  /** Unique, contrairement à `id`. */
  key: string;
  id: string;
  title: string;
  description: string;
  permissionMaps: PermissionMapView[];
  raw: string[];
}

export interface ActionView {
  text: string;
  url: string;
  category: string;
  icon: string;
}

export interface TransitionView {
  key: string;
  id: string;
  title: string;
  description: string;
  newState: string;
  trigger: string;
  beforeScript: string;
  afterScript: string;
  action: ActionView | null;
  guard: GuardView | null;
  raw: string[];
}

export interface VariableView {
  key: string;
  id: string;
  description: string;
  forCatalog: boolean;
  forStatus: boolean;
  updateAlways: boolean;
  default: { kind: "value" | "expression"; type: string; text: string } | null;
  /** Faux si le `<default>` a un contenu inconnu : il reste alors en lecture seule. */
  defaultEditable: boolean;
  guard: GuardView | null;
  raw: string[];
}

/** Cible d'une flèche dont la transition ou le `new_state` n'existe pas. */
export interface GhostView {
  key: string;
  missing: "state" | "transition";
  name: string;
}

/** Une flèche par `<exit-transition>`. */
export interface EdgeView {
  key: string;
  /** Clé d'état. */
  source: string;
  /** Clé d'état ou de nœud fantôme. Égale à `source` si `new_state` est vide. */
  target: string;
  transitionId: string;
  /** `null` si la transition n'existe pas. */
  transitionKey: string | null;
  /** `guard-expression` non vide de la transition. */
  expression: string | null;
}

export interface WorkflowView {
  id: string;
  title: string;
  description: string;
  stateVariable: string;
  initialState: string;
  initialStateKey: string | null;
  managerBypass: boolean;
  permissions: string[];
  states: StateView[];
  ghosts: GhostView[];
  edges: EdgeView[];
  transitions: TransitionView[];
  /** Transitions qu'aucune flèche ne montre. */
  orphanTransitionKeys: string[];
  variables: VariableView[];
  raw: string[];
}

/** Désigne une entité sans offset, qui pourrait être périmé. */
export type EntityRef = { kind: "workflow" } | { kind: "state" | "transition"; key: string };

export const stateKeys = (workflow: Workflow) => uniqueKeys(workflow.states.map(({ id }) => id));
export const transitionKeys = (workflow: Workflow) => uniqueKeys(workflow.transitions.map(({ id }) => id));
export const variableKeys = (workflow: Workflow) => uniqueKeys(workflow.variables.map(({ id }) => id));

export const findState = (workflow: Workflow, key: string): State | undefined =>
  workflow.states[stateKeys(workflow).indexOf(key)];
export const findTransition = (workflow: Workflow, key: string): Transition | undefined =>
  workflow.transitions[transitionKeys(workflow).indexOf(key)];
export const findVariable = (workflow: Workflow, key: string): Variable | undefined =>
  workflow.variables[variableKeys(workflow).indexOf(key)];

/** Tous les `<exit-transition>`, avec la clé de la flèche qui les montre. */
export function listExits(workflow: Workflow): { key: string; stateKey: string; state: State; exit: ExitTransition }[] {
  const keys = stateKeys(workflow);
  const exits = workflow.states.flatMap((state, index) =>
    state.exitTransitions.map((exit) => ({ stateKey: keys[index]!, state, exit })),
  );
  const edgeKeys = uniqueKeys(exits.map(({ stateKey, exit }) => `${stateKey}>${exit.transitionId}`));
  return exits.map((entry, index) => ({ key: edgeKeys[index]!, ...entry }));
}

/** Élément désigné par `ref`, ou `undefined` s'il n'existe plus. */
export function locate(workflow: Workflow, ref: EntityRef): Element | undefined {
  if (ref.kind === "workflow") {
    return workflow.source;
  }
  return (ref.kind === "state" ? findState : findTransition)(workflow, ref.key)?.source;
}

/** Vrai sans `<default>`, avec une valeur lue, ou avec un `<default>` vide. */
export function isDefaultEditable(document: XmlDocument, variable: Variable): boolean {
  const container = variable.source.children.find(({ name }) => name === "default");
  return (
    !container || variable.default !== null || (container.children.length === 0 && isBlank(document, container))
  );
}

/** Index de la première occurrence de chaque identifiant. */
function firstByID<T extends { id: string }>(entities: readonly T[]): Map<string, number> {
  const found = new Map<string, number>();
  entities.forEach(({ id }, index) => {
    if (!found.has(id)) {
      found.set(id, index);
    }
  });
  return found;
}

export function buildView(document: XmlDocument, workflow: Workflow): WorkflowView {
  const excerpts = (elements: Element[]) => elements.map((element) => excerpt(document, element));
  const guardView = (guard: Guard | null): GuardView | null =>
    guard && {
      permissions: guard.permissions.map(({ value }) => value),
      roles: guard.roles.map(({ value }) => value),
      groups: guard.groups.map(({ value }) => value),
      expression: guard.expression?.value ?? null,
      raw: excerpts(guard.raw),
    };

  const keysOfStates = stateKeys(workflow);
  const keysOfTransitions = transitionKeys(workflow);
  const keysOfVariables = variableKeys(workflow);
  const stateIndex = firstByID(workflow.states);
  const transitionIndex = firstByID(workflow.transitions);
  const stateKeyFor = (id: string): string | undefined => {
    const index = stateIndex.get(id);
    return index === undefined ? undefined : keysOfStates[index];
  };

  const ghosts = new Map<string, GhostView>();
  const ghostKey = (missing: GhostView["missing"], name: string): string => {
    const identity = `${missing}:${name}`;
    let ghost = ghosts.get(identity);
    if (!ghost) {
      let key = `?${identity}`;
      while (keysOfStates.includes(key)) {
        key = `?${key}`;
      }
      ghost = { key, missing, name };
      ghosts.set(identity, ghost);
    }
    return ghost.key;
  };

  const edges: EdgeView[] = listExits(workflow).map(({ key, stateKey: source, exit: { transitionId } }) => {
    const at = transitionIndex.get(transitionId);
    if (at === undefined) {
      const target = ghostKey("transition", transitionId);
      return { key, source, target, transitionId, transitionKey: null, expression: null };
    }
    const { newState, guard } = workflow.transitions[at]!;
    return {
      key,
      source,
      // Sans `new_state`, DCWorkflow reste dans le même état.
      target: newState === "" ? source : (stateKeyFor(newState) ?? ghostKey("state", newState)),
      transitionId,
      transitionKey: keysOfTransitions[at]!,
      expression: guard?.expression?.value || null,
    };
  });
  const shown = new Set(edges.map((edge) => edge.transitionKey));

  return {
    id: workflow.id,
    title: workflow.title,
    description: workflow.description,
    stateVariable: workflow.stateVariable,
    initialState: workflow.initialState,
    initialStateKey: stateKeyFor(workflow.initialState) ?? null,
    managerBypass: workflow.managerBypass,
    permissions: workflow.permissions.map(({ value }) => value),
    states: workflow.states.map((state, index) => ({
      key: keysOfStates[index]!,
      id: state.id,
      title: state.title,
      description: state.description,
      permissionMaps: state.permissionMaps.map((map) => ({
        name: map.name,
        acquired: map.acquired,
        roles: map.roles.map(({ value }) => value),
        raw: excerpts(map.raw),
      })),
      raw: excerpts(state.raw),
    })),
    ghosts: [...ghosts.values()],
    edges,
    transitions: workflow.transitions.map((transition, index) => ({
      key: keysOfTransitions[index]!,
      id: transition.id,
      title: transition.title,
      description: transition.description,
      newState: transition.newState,
      trigger: transition.trigger,
      beforeScript: transition.beforeScript,
      afterScript: transition.afterScript,
      action: transition.action && {
        text: transition.action.text,
        url: transition.action.url,
        category: transition.action.category,
        icon: transition.action.icon,
      },
      guard: guardView(transition.guard),
      raw: excerpts(transition.raw),
    })),
    orphanTransitionKeys: keysOfTransitions.filter((key) => !shown.has(key)),
    variables: workflow.variables.map((variable, index) => ({
      key: keysOfVariables[index]!,
      id: variable.id,
      description: variable.description,
      forCatalog: variable.forCatalog,
      forStatus: variable.forStatus,
      updateAlways: variable.updateAlways,
      default: variable.default && {
        kind: variable.default.kind,
        type: attributeValue(variable.default.source, "type") ?? "",
        text: variable.default.text,
      },
      defaultEditable: isDefaultEditable(document, variable),
      guard: guardView(variable.guard),
      raw: excerpts(variable.raw),
    })),
    raw: excerpts(workflow.raw),
  };
}

/** Texte source d'un élément, sans l'indentation de sa première ligne. */
function excerpt(document: XmlDocument, element: Element): string {
  const indent = element.lineIndent;
  const atLineStart = lineStartOf(document.text, element.start) + indent.length === element.start;
  return document.text
    .slice(element.start, element.end)
    .split(/\r?\n/)
    .map((line, index) => (index > 0 && atLineStart && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}
