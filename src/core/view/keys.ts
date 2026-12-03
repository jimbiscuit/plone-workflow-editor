/**
 * Unique keys from ids that are not necessarily unique: `id`, then `id#2`,
 * `id#3`… avoiding the ids already present.
 */
export function uniqueKeys(ids: readonly string[]): string[] {
  const reserved = new Set(ids);
  const taken = new Set<string>();
  return ids.map((id) => {
    let key = id;
    if (taken.has(key)) {
      let rank = 2;
      while (taken.has(`${id}#${rank}`) || reserved.has(`${id}#${rank}`)) {
        rank++;
      }
      key = `${id}#${rank}`;
    }
    taken.add(key);
    return key;
  });
}
