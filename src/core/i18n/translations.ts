import type { PoMessage } from "./po";

// Translations of states and transitions: the msgid is the `title`, looked up as is
// in the `locales` folder closest to the workflow, then higher up.

/** Without a workspace folder, how far to go up above the folder of the XML. */
export const MAX_PARENTS = 8;

/** The domain in which Plone translates workflow titles. */
const FIRST_DOMAIN = "plone";

/** A `.po` of a language. */
export interface Catalog {
  /** As displayed. */
  file: string;
  domain: string;
  /** Rank of the folder containing `locales`: 0 for that of the XML. */
  depth: number;
  messages: Map<string, PoMessage>;
}

export interface TranslationHit {
  text: string;
  file: string;
  line: number;
  domain: string;
}

export interface EntityTranslation {
  msgid: string;
  /** When the `title` is empty, the msgid is the id. */
  fromId: boolean;
  /** The first one is the one used; empty if the msgid is not found. */
  hits: TranslationHit[];
}

/** What the webview receives. */
export interface TranslationsView {
  /** The languages found in the `locales` folders. */
  languages: string[];
  /** The displayed language; `null` if none was found. */
  language: string | null;
  /** The `locales` folders searched, from the closest to the farthest. */
  localesFolders: string[];
  /** By state key. */
  states: Record<string, EntityTranslation>;
  /** By transition key. */
  transitions: Record<string, EntityTranslation>;
}

export interface TranslatableEntity {
  key: string;
  id: string;
  title: string;
}

export interface TranslatableEntities {
  states: readonly TranslatableEntity[];
  transitions: readonly TranslatableEntity[];
}

/**
 * The folders in which to look for `locales`, closest first: that of the file,
 * then its parents up to `boundary` included. If `boundary` does not contain the
 * file, we go up at most `maxParents` folders. URI paths.
 */
export function ancestorPaths(filePath: string, boundary: string | null, maxParents = MAX_PARENTS): string[] {
  const segments = filePath.split("/").filter(Boolean).slice(0, -1);
  const folders = Array.from({ length: segments.length + 1 }, (_, up) =>
    ["", ...segments.slice(0, segments.length - up)].join("/") || "/",
  );
  const last = boundary === null ? -1 : folders.indexOf(boundary.replace(/(?!^)\/+$/, ""));
  return folders.slice(0, last < 0 ? maxParents + 1 : last + 1);
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Proximity first; within one `locales`, the `plone` domain, then the others in alphabetical order. */
export const compareCatalogs = (a: Catalog, b: Catalog): number =>
  a.depth - b.depth ||
  Number(b.domain === FIRST_DOMAIN) - Number(a.domain === FIRST_DOMAIN) ||
  order(a.domain, b.domain) ||
  order(a.file, b.file);

/** The preferred language if it exists, otherwise French, otherwise the first one. */
export function pickLanguage(available: readonly string[], preferred: string | undefined): string | null {
  if (preferred !== undefined && available.includes(preferred)) {
    return preferred;
  }
  return (
    available.find((language) => language === "fr") ??
    available.find((language) => /^fr[-_]/.test(language)) ??
    available[0] ??
    null
  );
}

export function translateEntities(
  entities: TranslatableEntities,
  catalogs: readonly Catalog[],
): Pick<TranslationsView, "states" | "transitions"> {
  const sorted = [...catalogs].sort(compareCatalogs);
  const translate = ({ key, id, title }: TranslatableEntity): [string, EntityTranslation] => {
    const msgid = title || id;
    const hits = sorted.flatMap(({ file, domain, messages }) => {
      const message = messages.get(msgid);
      return message ? [{ text: message.text, line: message.line, file, domain }] : [];
    });
    return [key, { msgid, fromId: title === "", hits }];
  };
  return {
    states: Object.fromEntries(entities.states.map(translate)),
    transitions: Object.fromEntries(entities.transitions.map(translate)),
  };
}
