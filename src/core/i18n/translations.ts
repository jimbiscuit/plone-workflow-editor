import type { PoMessage } from "./po";

// Traductions des états et des transitions : le msgid est le `title`, cherché tel
// quel dans le dossier `locales` le plus proche du workflow, puis plus haut.

/** Sans dossier de travail, jusqu'où remonter au-dessus du dossier du XML. */
export const MAX_PARENTS = 8;

/** Le domaine où Plone traduit les titres des workflows. */
const FIRST_DOMAIN = "plone";

/** Un `.po` d'une langue. */
export interface Catalog {
  /** Tel qu'affiché. */
  file: string;
  domain: string;
  /** Rang du dossier qui contient `locales` : 0 pour celui du XML. */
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
  /** Le `title` étant vide, le msgid est l'identifiant. */
  fromId: boolean;
  /** La première est celle utilisée ; vide si le msgid est introuvable. */
  hits: TranslationHit[];
}

/** Ce que la webview reçoit. */
export interface TranslationsView {
  /** Les langues trouvées dans les dossiers `locales`. */
  languages: string[];
  /** La langue affichée ; `null` si aucune n'a été trouvée. */
  language: string | null;
  /** Les dossiers `locales` consultés, du plus proche au plus lointain. */
  localesFolders: string[];
  /** Par clé d'état. */
  states: Record<string, EntityTranslation>;
  /** Par clé de transition. */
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
 * Les dossiers où chercher `locales`, le plus proche d'abord : celui du fichier,
 * puis ses parents jusqu'à `boundary` inclus. Si `boundary` ne contient pas le
 * fichier, on remonte de `maxParents` dossiers au plus. Chemins d'URI.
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

/** La proximité d'abord ; dans un même `locales`, le domaine `plone`, puis les autres dans l'ordre alphabétique. */
export const compareCatalogs = (a: Catalog, b: Catalog): number =>
  a.depth - b.depth ||
  Number(b.domain === FIRST_DOMAIN) - Number(a.domain === FIRST_DOMAIN) ||
  order(a.domain, b.domain) ||
  order(a.file, b.file);

/** La langue préférée si elle existe, sinon le français, sinon la première. */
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
