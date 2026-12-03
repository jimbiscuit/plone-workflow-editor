import { sameValue } from "../edit/permissions";
import { removeElement, setAttr, type TextEdit } from "../edit/primitives";
import type { EntityTranslation, TranslationsView } from "../i18n/translations";
import type { PermissionMap, State, Workflow } from "../model/dcworkflow";
import { type EntityRef, listExits, stateKeys, transitionKeys } from "../view/workflowView";
import type { Range } from "../xml/tokenizer";
import { type Element, findAttribute, type XmlDocument } from "../xml/tree";

export type Severity = "error" | "warning" | "info";

/** Each rule and its default severity. The ids are repeated in package.json. */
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

/** `ploneWorkflow.validation.rules` setting, as written: nothing is guaranteed in it. */
export type RuleSettings = Readonly<Record<string, unknown>>;

export interface QuickFix {
  title: string;
  edits: TextEdit[];
}

export interface Problem {
  ruleId: RuleId;
  severity: Severity;
  message: string;
  /** Text to underline. */
  range: Range;
  /** Entity concerned. */
  ref: EntityRef;
  /** Key of the arrow, when only one is at fault. */
  edgeKey?: string;
  /** Permission at fault: the matrix marks its cell or its row. */
  permission?: string;
  fix?: QuickFix;
}

/** What the webview receives: without offsets, which could be stale. */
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

/** Configured severity, or `null` if the rule is disabled. An unknown value is ignored. */
function severityOf(ruleId: RuleId, settings: RuleSettings): Severity | null {
  const wanted = settings[ruleId];
  if (wanted === "off") {
    return null;
  }
  return wanted === "error" || wanted === "warning" || wanted === "info" ? wanted : RULES[ruleId];
}

type Found = Omit<Problem, "severity">;

/** Problems of a workflow, in text order. */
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
 * States and transitions without a translation in the displayed language. Apart
 * from `validate`: the `.po` are read after the XML, and nothing is reported before.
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
  // Without any `.po`, one problem per entity would teach nothing more.
  if (language === null) {
    const searched =
      localesFolders.length > 0
        ? `in ${localesFolders.join(", ")}`
        : "no “locales” folder near this file";
    return [
      {
        ruleId,
        severity,
        message: `No translation: no PO file found (${searched}).`,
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
        ? `empty title, no msgid equal to the id`
        : `no msgid “${translation.msgid}”`;
      return [
        {
          ruleId,
          severity,
          message: `Translation not found (${language}) for ${kind === "state" ? "state" : "transition"} “${id}”: ${searched}.`,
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
  /** The states with their reference. */
  states: { state: State; ref: EntityRef }[];
  transitionRefs: EntityRef[];
  stateIds: Set<string>;
  transitionIds: Set<string>;
  /** Declared permissions, without duplicates. */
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

/** The value of an attribute; the whole attribute if it is empty, the opening tag if it is missing. */
function attributeRange(element: Element, name: string): Range {
  const attribute = findAttribute(element, name);
  if (!attribute) {
    return element.openTag;
  }
  const { start, end } = attribute.valueRange;
  return start < end ? attribute.valueRange : attribute.range;
}

const rangeOf = ({ start, end }: Element): Range => ({ start, end });

/** References designate the first occurrence: later namesakes are ignored. */
const firstOccurrences = <T>(entries: readonly T[], id: (entry: T) => string): T[] => {
  const seen = new Set<string>();
  return entries.filter((entry) => !seen.has(id(entry)) && Boolean(seen.add(id(entry))));
};

function unknownTransitions(workflow: Workflow, { transitionIds }: Index): Found[] {
  return listExits(workflow)
    .filter(({ exit }) => !transitionIds.has(exit.transitionId))
    .map(({ key, stateKey, state, exit }) => ({
      ruleId: "unknown-transition",
      message: `State “${state.id}” offers transition “${exit.transitionId}”, which does not exist.`,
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
          ? "initial_state is not set."
          : `initial_state designates state “${initialState}”, which does not exist.`,
      range: attributeRange(workflow.source, "initial_state"),
      ref: { kind: "workflow" },
    });
  }
  workflow.transitions.forEach(({ id, newState, source }, at) => {
    // Without `new_state`, the transition stays in the same state.
    if (newState !== "" && !stateIds.has(newState)) {
      found.push({
        ruleId: "unknown-state",
        message: `Transition “${id}” leads to state “${newState}”, which does not exist.`,
        range: attributeRange(source, "new_state"),
        ref: transitionRefs[at]!,
      });
    }
  });
  return found;
}

/** Beyond this share of the written name, the closest permission is probably another one. */
const MAX_TYPO_RATIO = 0.2;

/** The closest declared permission, if it is the only one at that distance and close enough. */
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
        const message = `“${map.name}”, mapped in state “${state.id}”, is not a declared permission.`;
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
        // Renaming would create a second map for the same permission.
        if (state.permissionMaps.some(({ name }) => name === suggestion)) {
          return { ...base, message: `${message} Close to “${suggestion}”, already mapped in this state.` };
        }
        return {
          ...base,
          message: `${message} Did you mean “${suggestion}”?`,
          fix: { title: `Replace with “${suggestion}”`, edits: setAttr(map.source, "name", suggestion) },
        };
      }),
  );
}

/** A permission mapped nowhere is reported only once, on its declaration. */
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
              ? `“${permission}” has no permission-map in the only state.`
              : `“${permission}” has no permission-map in any of the ${states.length} states.`,
          range: rangeOf(declaration),
          ref: { kind: "workflow" },
          permission,
        },
      ];
    }
    return lacking.map(({ state, ref }) => ({
      ruleId: "missing-permission-map",
      message: `State “${state.id}” has no permission-map for “${permission}”.`,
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
  /** States reached by an arrow coming from another state. */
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
      message: `State “${state.id}” is isolated: no transition goes into or out of it.`,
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
      message: `Transition “${transition.id}” is not offered by any state.`,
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
        message: `Role “${value}” is duplicated for “${map.name}” in state “${state.id}”.`,
        range: rangeOf(source),
        ref,
        permission: map.name,
        fix: { title: `Remove the duplicate role “${value}”`, edits: removeElement(document, source) },
      })),
    ),
  );
}

/**
 * The maps that follow the first one of a same permission in a state. The views
 * only display the first one, and its cell cannot be edited.
 */
function duplicatePermissionMaps(document: XmlDocument, { states }: Index): Found[] {
  const valueOf = ({ acquired, roles }: PermissionMap) => ({ acquired, roles: roles.map(({ value }) => value) });
  /** Removing the map loses nothing: no comment, no element the editor does not interpret. */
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
      const compared = identical ? "identical to the first one" : "different from the first one";
      return [
        {
          ruleId: "duplicate-permission-map",
          message: `State “${state.id}” has another permission-map for “${map.name}”, ${compared}: only the first one is displayed.`,
          range: attributeRange(map.source, "name"),
          ref,
          permission: map.name,
          // Between two different maps, the choice is up to the developer.
          ...(identical && removable(map)
            ? {
                fix: {
                  title: `Remove the duplicate permission-map of “${map.name}”`,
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
        message: `${subject} already has the id “${id}”: references designate the first occurrence.`,
        range: attributeRange(source, attribute),
        ref,
      }));
  };
  return [
    ...repeated(
      "Another state",
      "state_id",
      states.map(({ state, ref }) => ({ id: state.id, source: state.source, ref })),
    ),
    ...repeated(
      "Another transition",
      "transition_id",
      workflow.transitions.map(({ id, source }, at) => ({ id, source, ref: transitionRefs[at]! })),
    ),
  ];
}
