import { sameValue } from "../edit/permissions";
import { removeElement, setAttr, type TextEdit } from "../edit/primitives";
import type { EntityTranslation, TranslationsView } from "../i18n/translations";
import type { PermissionMap, State, Workflow } from "../model/dcworkflow";
import { type EntityRef, listExits, stateKeys, transitionKeys } from "../view/workflowView";
import type { Range } from "../xml/tokenizer";
import { type Element, findAttribute, type XmlDocument } from "../xml/tree";

export type Severity = "error" | "warning" | "info";

/** Chaque règle et sa sévérité par défaut. Les identifiants sont repris dans package.json. */
export const RULES = {
  "unknown-transition": "error",
  "unknown-state": "error",
  "undeclared-permission": "error",
  "missing-permission-map": "warning",
  "isolated-state": "warning",
  "orphan-transition": "warning",
  "duplicate-role": "warning",
  "duplicate-permission-map": "error",
  "duplicate-id": "error",
  "missing-translation": "error",
} as const satisfies Record<string, Severity>;

export type RuleId = keyof typeof RULES;

/** Réglage `ploneWorkflow.validation.rules`, tel qu'écrit : rien n'y est garanti. */
export type RuleSettings = Readonly<Record<string, unknown>>;

export interface QuickFix {
  title: string;
  edits: TextEdit[];
}

export interface Problem {
  ruleId: RuleId;
  severity: Severity;
  message: string;
  /** Texte à souligner. */
  range: Range;
  /** Entité concernée. */
  ref: EntityRef;
  /** Clé de la flèche, quand une seule est en cause. */
  edgeKey?: string;
  /** Permission en cause : la matrice marque sa case ou sa ligne. */
  permission?: string;
  fix?: QuickFix;
}

/** Ce que la webview reçoit : sans offsets, qui pourraient être périmés. */
export type ProblemView = Pick<Problem, "ruleId" | "severity" | "message" | "ref" | "edgeKey" | "permission">;

export const problemViews = (problems: readonly Problem[]): ProblemView[] =>
  problems.map(({ ruleId, severity, message, ref, edgeKey, permission }) => ({
    ruleId,
    severity,
    message,
    ref,
    edgeKey,
    permission,
  }));

/** Sévérité réglée, ou `null` si la règle est désactivée. Une valeur inconnue est ignorée. */
function severityOf(ruleId: RuleId, settings: RuleSettings): Severity | null {
  const wanted = settings[ruleId];
  if (wanted === "off") {
    return null;
  }
  return wanted === "error" || wanted === "warning" || wanted === "info" ? wanted : RULES[ruleId];
}

type Found = Omit<Problem, "severity">;

/** Anomalies d'un workflow, dans l'ordre du texte. */
export function validate(document: XmlDocument, workflow: Workflow, settings: RuleSettings = {}): Problem[] {
  const index = indexOf(workflow);
  return [
    ...unknownTransitions(workflow, index),
    ...unknownStates(workflow, index),
    ...undeclaredPermissions(index),
    ...missingPermissionMaps(index),
    ...isolatedStates(workflow, index),
    ...orphanTransitions(workflow, index),
    ...duplicateRoles(document, index),
    ...duplicatePermissionMaps(document, index),
    ...duplicateIds(workflow, index),
  ]
    .flatMap((found): Problem[] => {
      const severity = severityOf(found.ruleId, settings);
      return severity ? [{ ...found, severity }] : [];
    })
    .sort((a, b) => a.range.start - b.range.start);
}

/**
 * Les états et transitions sans traduction dans la langue affichée. À part de
 * `validate` : les `.po` sont lus après le XML, et rien n'est signalé avant.
 */
export function missingTranslations(
  workflow: Workflow,
  translations: TranslationsView,
  settings: RuleSettings = {},
): Problem[] {
  const ruleId = "missing-translation";
  const severity = severityOf(ruleId, settings);
  if (!severity) {
    return [];
  }
  const { language, localesFolders } = translations;
  // Sans aucun `.po`, une anomalie par entité n'apprendrait rien de plus.
  if (language === null) {
    const searched =
      localesFolders.length > 0
        ? `dans ${localesFolders.join(", ")}`
        : "aucun dossier « locales » près de ce fichier";
    return [
      {
        ruleId,
        severity,
        message: `Aucune traduction : aucun fichier PO trouvé (${searched}).`,
        range: attributeRange(workflow.source, "workflow_id"),
        ref: { kind: "workflow" },
      },
    ];
  }
  const missing = (
    kind: "state" | "transition",
    keys: string[],
    entries: readonly { id: string; source: Element }[],
    found: Record<string, EntityTranslation>,
  ): Problem[] =>
    entries.flatMap(({ id, source }, at): Problem[] => {
      const key = keys[at]!;
      const translation = found[key];
      if (!translation || translation.hits.length > 0) {
        return [];
      }
      const searched = translation.fromId
        ? `title vide, aucun msgid égal à l'identifiant`
        : `aucun msgid « ${translation.msgid} »`;
      return [
        {
          ruleId,
          severity,
          message: `Traduction introuvable (${language}) pour ${kind === "state" ? "l'état" : "la transition"} « ${id} » : ${searched}.`,
          range: attributeRange(source, "title"),
          ref: { kind, key },
        },
      ];
    });
  return [
    ...missing("state", stateKeys(workflow), workflow.states, translations.states),
    ...missing("transition", transitionKeys(workflow), workflow.transitions, translations.transitions),
  ];
}

interface Index {
  /** Les états avec leur référence. */
  states: { state: State; ref: EntityRef }[];
  transitionRefs: EntityRef[];
  stateIds: Set<string>;
  transitionIds: Set<string>;
  /** Permissions déclarées, sans doublon. */
  declared: Map<string, Element>;
}

function indexOf(workflow: Workflow): Index {
  const keysOfStates = stateKeys(workflow);
  const declared = new Map<string, Element>();
  for (const { value, source } of workflow.permissions) {
    if (!declared.has(value)) {
      declared.set(value, source);
    }
  }
  return {
    states: workflow.states.map((state, at) => ({ state, ref: { kind: "state", key: keysOfStates[at]! } })),
    transitionRefs: transitionKeys(workflow).map((key) => ({ kind: "transition", key })),
    stateIds: new Set(workflow.states.map(({ id }) => id)),
    transitionIds: new Set(workflow.transitions.map(({ id }) => id)),
    declared,
  };
}

/** La valeur d'un attribut ; l'attribut entier si elle est vide, la balise ouvrante s'il manque. */
function attributeRange(element: Element, name: string): Range {
  const attribute = findAttribute(element, name);
  if (!attribute) {
    return element.openTag;
  }
  const { start, end } = attribute.valueRange;
  return start < end ? attribute.valueRange : attribute.range;
}

const rangeOf = ({ start, end }: Element): Range => ({ start, end });

/** Les références désignent la première occurrence : les homonymes suivants sont ignorés. */
const firstOccurrences = <T>(entries: readonly T[], id: (entry: T) => string): T[] => {
  const seen = new Set<string>();
  return entries.filter((entry) => !seen.has(id(entry)) && Boolean(seen.add(id(entry))));
};

function unknownTransitions(workflow: Workflow, { transitionIds }: Index): Found[] {
  return listExits(workflow)
    .filter(({ exit }) => !transitionIds.has(exit.transitionId))
    .map(({ key, stateKey, state, exit }) => ({
      ruleId: "unknown-transition",
      message: `L'état « ${state.id} » propose la transition « ${exit.transitionId} », qui n'existe pas.`,
      range: attributeRange(exit.source, "transition_id"),
      ref: { kind: "state", key: stateKey },
      edgeKey: key,
    }));
}

function unknownStates(workflow: Workflow, { stateIds, transitionRefs }: Index): Found[] {
  const found: Found[] = [];
  const { initialState } = workflow;
  if (!stateIds.has(initialState)) {
    found.push({
      ruleId: "unknown-state",
      message:
        initialState === ""
          ? "initial_state n'est pas renseigné."
          : `initial_state désigne l'état « ${initialState} », qui n'existe pas.`,
      range: attributeRange(workflow.source, "initial_state"),
      ref: { kind: "workflow" },
    });
  }
  workflow.transitions.forEach(({ id, newState, source }, at) => {
    // Sans `new_state`, la transition reste dans le même état.
    if (newState !== "" && !stateIds.has(newState)) {
      found.push({
        ruleId: "unknown-state",
        message: `La transition « ${id} » mène à l'état « ${newState} », qui n'existe pas.`,
        range: attributeRange(source, "new_state"),
        ref: transitionRefs[at]!,
      });
    }
  });
  return found;
}

/** Au-delà de cette part du nom écrit, la permission la plus proche est probablement une autre. */
const MAX_TYPO_RATIO = 0.2;

/** La permission déclarée la plus proche, si elle est la seule à cette distance et assez proche. */
export function closestPermission(name: string, declared: Iterable<string>): string | undefined {
  const limit = Math.floor(name.length * MAX_TYPO_RATIO);
  let best: string | undefined;
  let bestDistance = limit + 1;
  for (const candidate of declared) {
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    } else if (distance === bestDistance) {
      best = undefined;
    }
  }
  return best;
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(substitution, previous[j]! + 1, current[j - 1]! + 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

function undeclaredPermissions({ states, declared }: Index): Found[] {
  return states.flatMap(({ state, ref }) =>
    state.permissionMaps
      .filter((map) => !declared.has(map.name))
      .map((map): Found => {
        const message = `« ${map.name} », mappée dans l'état « ${state.id} », n'est pas une permission déclarée.`;
        const base = {
          ruleId: "undeclared-permission" as const,
          range: attributeRange(map.source, "name"),
          ref,
          permission: map.name,
        };
        const suggestion = closestPermission(map.name, declared.keys());
        if (suggestion === undefined) {
          return { ...base, message };
        }
        // Renommer créerait une seconde map pour la même permission.
        if (state.permissionMaps.some(({ name }) => name === suggestion)) {
          return { ...base, message: `${message} Proche de « ${suggestion} », déjà mappée dans cet état.` };
        }
        return {
          ...base,
          message: `${message} Vouliez-vous dire « ${suggestion} » ?`,
          fix: { title: `Remplacer par « ${suggestion} »`, edits: setAttr(map.source, "name", suggestion) },
        };
      }),
  );
}

/** Une permission mappée nulle part est signalée une seule fois, sur sa déclaration. */
function missingPermissionMaps({ states, declared }: Index): Found[] {
  const mapped = states.map(({ state }) => new Set(state.permissionMaps.map(({ name }) => name)));
  return [...declared].flatMap(([permission, declaration]): Found[] => {
    const lacking = states.filter((_, at) => !mapped[at]!.has(permission));
    if (lacking.length === 0) {
      return [];
    }
    if (lacking.length === states.length) {
      return [
        {
          ruleId: "missing-permission-map",
          message:
            states.length === 1
              ? `« ${permission} » n'a pas de permission-map dans le seul état.`
              : `« ${permission} » n'a de permission-map dans aucun des ${states.length} états.`,
          range: rangeOf(declaration),
          ref: { kind: "workflow" },
          permission,
        },
      ];
    }
    return lacking.map(({ state, ref }) => ({
      ruleId: "missing-permission-map",
      message: `L'état « ${state.id} » n'a pas de permission-map pour « ${permission} ».`,
      range: attributeRange(state.source, "state_id"),
      ref,
      permission,
    }));
  });
}

function isolatedStates(workflow: Workflow, { states }: Index): Found[] {
  if (states.length < 2) {
    return [];
  }
  const transitions = new Map(
    firstOccurrences(workflow.transitions, ({ id }) => id).map((transition) => [transition.id, transition]),
  );
  /** États qu'une flèche venue d'un autre état atteint. */
  const reached = new Set(
    workflow.states.flatMap((state) =>
      state.exitTransitions.flatMap(({ transitionId }) => {
        const target = transitions.get(transitionId)?.newState;
        return target && target !== state.id ? [target] : [];
      }),
    ),
  );
  return firstOccurrences(states, ({ state }) => state.id)
    .filter(({ state }) => state.exitTransitions.length === 0 && !reached.has(state.id))
    .map(({ state, ref }) => ({
      ruleId: "isolated-state",
      message: `L'état « ${state.id} » est isolé : aucune transition n'y entre ni n'en sort.`,
      range: attributeRange(state.source, "state_id"),
      ref,
    }));
}

function orphanTransitions(workflow: Workflow, { transitionRefs }: Index): Found[] {
  const used = new Set(workflow.states.flatMap((state) => state.exitTransitions.map((exit) => exit.transitionId)));
  const entries = workflow.transitions.map((transition, at) => ({ transition, ref: transitionRefs[at]! }));
  return firstOccurrences(entries, ({ transition }) => transition.id)
    .filter(({ transition }) => !used.has(transition.id))
    .map(({ transition, ref }) => ({
      ruleId: "orphan-transition",
      message: `La transition « ${transition.id} » n'est proposée par aucun état.`,
      range: attributeRange(transition.source, "transition_id"),
      ref,
    }));
}

function duplicateRoles(document: XmlDocument, { states }: Index): Found[] {
  const repeated = (map: PermissionMap) => {
    const seen = new Set<string>();
    return map.roles.filter(({ value }) => seen.has(value) || !seen.add(value));
  };
  return states.flatMap(({ state, ref }) =>
    state.permissionMaps.flatMap((map) =>
      repeated(map).map(({ value, source }) => ({
        ruleId: "duplicate-role" as const,
        message: `Le rôle « ${value} » est en double pour « ${map.name} » dans l'état « ${state.id} ».`,
        range: rangeOf(source),
        ref,
        permission: map.name,
        fix: { title: `Retirer le rôle « ${value} » en double`, edits: removeElement(document, source) },
      })),
    ),
  );
}

/**
 * Les maps qui suivent la première d'une même permission dans un état. Les vues
 * n'affichent que la première, et sa case n'est pas modifiable.
 */
function duplicatePermissionMaps(document: XmlDocument, { states }: Index): Found[] {
  const valueOf = ({ acquired, roles }: PermissionMap) => ({ acquired, roles: roles.map(({ value }) => value) });
  /** Retirer la map ne perd rien : ni commentaire, ni élément que l'éditeur n'interprète pas. */
  const removable = ({ source, raw }: PermissionMap) =>
    raw.length === 0 && !document.text.slice(source.start, source.end).includes("<!--");
  return states.flatMap(({ state, ref }) => {
    const firsts = new Map<string, PermissionMap>();
    return state.permissionMaps.flatMap((map): Found[] => {
      const first = firsts.get(map.name);
      if (!first) {
        firsts.set(map.name, map);
        return [];
      }
      const identical = sameValue(valueOf(first), valueOf(map));
      const compared = identical ? "identique à la première" : "différente de la première";
      return [
        {
          ruleId: "duplicate-permission-map",
          message: `L'état « ${state.id} » a une autre permission-map pour « ${map.name} », ${compared} : seule la première est affichée.`,
          range: attributeRange(map.source, "name"),
          ref,
          permission: map.name,
          // Entre deux maps différentes, le choix revient au développeur.
          ...(identical && removable(map)
            ? {
                fix: {
                  title: `Retirer la permission-map en double de « ${map.name} »`,
                  edits: removeElement(document, map.source),
                },
              }
            : {}),
        },
      ];
    });
  });
}

function duplicateIds(workflow: Workflow, { states, transitionRefs }: Index): Found[] {
  const repeated = (
    subject: string,
    attribute: string,
    entries: { id: string; source: Element; ref: EntityRef }[],
  ): Found[] => {
    const firsts = new Set(firstOccurrences(entries, ({ id }) => id));
    return entries
      .filter((entry) => !firsts.has(entry))
      .map(({ id, source, ref }) => ({
        ruleId: "duplicate-id",
        message: `${subject} porte déjà l'identifiant « ${id} » : les références désignent la première occurrence.`,
        range: attributeRange(source, attribute),
        ref,
      }));
  };
  return [
    ...repeated(
      "Un autre état",
      "state_id",
      states.map(({ state, ref }) => ({ id: state.id, source: state.source, ref })),
    ),
    ...repeated(
      "Une autre transition",
      "transition_id",
      workflow.transitions.map(({ id, source }, at) => ({ id, source, ref: transitionRefs[at]! })),
    ),
  ];
}
