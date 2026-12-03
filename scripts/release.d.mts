export type Level = "none" | "patch" | "minor" | "major";
export function commitLevel(message: string): Level;
export function nextVersion(version: string, messages: string[]): string | null;
