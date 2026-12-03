export type Level = "none" | "patch" | "minor" | "major";
export function commitLevel(message: string): Level;
export function nextVersion(version: string, messages: string[]): string | null;
export function changelogSection(
  version: string,
  date: string,
  commits: { hash: string; message: string }[],
): string;
