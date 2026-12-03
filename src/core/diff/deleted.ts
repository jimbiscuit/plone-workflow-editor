import type { Deleted } from "./types";

/**
 * The keys of `before` missing from `present`, each with the closest preceding
 * key that remains.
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
