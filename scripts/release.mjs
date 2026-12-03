// Bumps the version from the Conventional Commits made since the last release,
// then commits and tags it. Run by `pnpm run package`.
//
//   node scripts/release.mjs            bump, commit and tag (if a feat/fix was made)
//   node scripts/release.mjs --check    only check that a release could be made
//   node scripts/release.mjs --dry-run  print the next version, write nothing

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LEVELS = ["none", "patch", "minor", "major"];

/** Level of one commit message: "none", "patch", "minor" or "major". */
export function commitLevel(message) {
  const header = message.split("\n", 1)[0];
  const match = /^(\w+)(?:\([^)]*\))?(!)?: /.exec(header);
  if (!match) return "none";
  if (match[2] === "!" || /^BREAKING[ -]CHANGE: /m.test(message)) return "major";
  if (match[1] === "feat") return "minor";
  if (match[1] === "fix" || match[1] === "perf") return "patch";
  return "none";
}

/**
 * Next version, or null when no commit calls for a release.
 * While the version is 0.x, a breaking change only raises the minor.
 */
export function nextVersion(version, messages) {
  let level = "none";
  for (const message of messages) {
    const candidate = commitLevel(message);
    if (LEVELS.indexOf(candidate) > LEVELS.indexOf(level)) level = candidate;
  }
  if (level === "none") return null;
  const [major, minor, patch] = version.split(".").map(Number);
  if (level === "major" && major === 0) level = "minor";
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

const SECTIONS = [
  ["breaking", "⚠ Breaking changes"],
  ["feat", "Features"],
  ["fix", "Bug fixes"],
  ["perf", "Performance"],
];

/**
 * Changelog section of a release, from the commits it contains.
 * `commits` are `{ hash, message }`; only breaking changes, feat, fix and perf are listed
 * (the same commits that call for a release).
 */
export function changelogSection(version, date, commits) {
  const groups = new Map(SECTIONS.map(([key]) => [key, []]));
  for (const { hash, message } of commits) {
    const header = message.split("\n", 1)[0];
    const match = /^(\w+)(?:\(([^)]*)\))?(!)?: (.+)$/.exec(header);
    if (!match) continue;
    const [, type, scope, bang, subject] = match;
    const footer = /^BREAKING[ -]CHANGE: (.+)$/m.exec(message)?.[1];
    const line = `- ${scope ? `**${scope}:** ` : ""}${subject} (${hash})`;
    if (bang || footer) groups.get("breaking").push(footer ? `${line}: ${footer}` : line);
    else if (groups.has(type)) groups.get(type).push(line);
  }
  const body = SECTIONS.filter(([key]) => groups.get(key).length > 0).map(
    ([key, title]) => `### ${title}\n\n${groups.get(key).join("\n")}`,
  );
  return [`## [${version}] - ${date}`, ...body].join("\n\n") + "\n";
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** The last release tag, else the commit that last changed the version line. */
function baseRevision() {
  try {
    return execFileSync("git", ["describe", "--tags", "--match", "v*", "--abbrev=0"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return git("log", "-1", "--format=%H", "-G", '^  "version"', "--", "package.json");
  }
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const dryRun = args.includes("--dry-run");

  const manifestUrl = new URL("../package.json", import.meta.url);
  const manifest = readFileSync(manifestUrl, "utf8");
  const current = /^ {2}"version": "([^"]+)"/m.exec(manifest)?.[1];
  if (!current) throw new Error('No "version" found in package.json.');

  const base = baseRevision();
  const commits = git("log", `${base}..HEAD`, "--format=%h%x01%B%x00")
    .split("\0")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash, ...message] = entry.split("\x01");
      return { hash, message: message.join("\x01").trim() };
    });
  const messages = commits.map((commit) => commit.message);
  const next = nextVersion(current, messages);

  if (!next) {
    console.log(`No feat or fix since ${base.slice(0, 12)}: packaging version ${current}.`);
    return;
  }
  console.log(`Version ${current} -> ${next}`);
  if (dryRun) return;

  if (git("status", "--porcelain")) {
    throw new Error(
      `Version ${next} needs a clean working tree: commit or stash your changes first.`,
    );
  }
  if (check) return;

  writeFileSync(manifestUrl, manifest.replace(/^( {2}"version": ")[^"]+/m, `$1${next}`));
  const readmeUrl = new URL("../README.md", import.meta.url);
  const readme = readFileSync(readmeUrl, "utf8");
  writeFileSync(
    readmeUrl,
    readme.replaceAll(`plone-workflow-editor-${current}.vsix`, `plone-workflow-editor-${next}.vsix`),
  );
  const changelogUrl = new URL("../CHANGELOG.md", import.meta.url);
  const section = changelogSection(next, new Date().toISOString().slice(0, 10), commits);
  const previous = existsSync(changelogUrl)
    ? readFileSync(changelogUrl, "utf8").replace(/^# Changelog\n+/, "")
    : "";
  writeFileSync(changelogUrl, `# Changelog\n\n${section}${previous ? `\n${previous}` : ""}`);
  git("add", "package.json", "README.md", "CHANGELOG.md");
  git("commit", "-m", `chore(release): ${next}`);
  git("tag", "-a", `v${next}`, "-m", next);
  console.log(`Committed and tagged v${next} (not pushed).`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
