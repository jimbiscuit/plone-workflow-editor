/**
 * Clés uniques à partir d'identifiants qui ne le sont pas forcément : `id`, puis
 * `id#2`, `id#3`… en évitant les identifiants déjà présents.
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
