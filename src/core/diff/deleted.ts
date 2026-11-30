import type { Deleted } from "./types";

/**
 * Les clés de `before` absentes de `present`, chacune avec la plus proche clé
 * précédente qui subsiste.
 */
export function deletedAmong<T>(
  before: readonly T[],
  keyOf: (item: T, index: number) => string,
  present: ReadonlySet<string>,
): (Deleted<T> & { key: string })[] {
  const found: (Deleted<T> & { key: string })[] = [];
  let after: string | null = null;
  before.forEach((item, index) => {
    const key = keyOf(item, index);
    if (present.has(key)) {
      after = key;
    } else {
      found.push({ key, item, after });
    }
  });
  return found;
}
