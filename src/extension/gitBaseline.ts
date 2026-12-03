// The version of a file at the last commit, read with the `git` command. The API
// of the built-in Git extension depends on the repositories it detected: with its
// default settings, a parent or nested repository (buildout) may escape it.

import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import * as vscode from "vscode";

const RELOAD_DELAY_MS = 300;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * `none`: nothing to compare (outside a repository, ignored file, git unavailable).
 * `new`: the file is not in the last commit.
 */
export type Baseline =
  | { kind: "none" }
  | { kind: "new" }
  | { kind: "committed"; blob: string; encoding: string; text: string };

export interface BaselineSource extends vscode.Disposable {
  /** `none` until the first read has succeeded. */
  readonly current: Baseline;
  /** After a commit, a branch change… only if `current` changes. */
  readonly onDidChange: vscode.Event<void>;
  /** Re-reads in case a change escaped the watching. */
  refresh(): Promise<void>;
}

export type BaselineFactory = (document: vscode.TextDocument) => BaselineSource;

export const gitBaseline: BaselineFactory = (document) => new GitBaseline(document);

const NONE: Baseline = { kind: "none" };

interface Result {
  /** git exit code. */
  code: number;
  stdout: Buffer;
}

/** The executables to try: the setting of the Git extension, otherwise the one in `PATH`. */
function executables(uri: vscode.Uri): string[] {
  const setting = vscode.workspace.getConfiguration("git", uri).get<string | string[] | null>("path");
  const paths = [setting ?? []].flat().filter(Boolean);
  return paths.length > 0 ? paths : ["git"];
}

function execute(executable: string, cwd: string, args: string[]): Promise<Result> {
  // `core.fsmonitor` designates a program: the configuration of a repository must not launch anything.
  const options = ["-c", "core.fsmonitor=false", ...args];
  return new Promise((done, fail) => {
    execFile(
      executable,
      options,
      {
        cwd,
        encoding: "buffer",
        maxBuffer: MAX_BYTES,
        timeout: TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) => {
        if (!error) {
          done({ code: 0, stdout });
        } else if (typeof error.code === "number") {
          done({ code: error.code, stdout });
        } else {
          fail(error);
        }
      },
    );
  });
}

async function runner(uri: vscode.Uri, cwd: string) {
  let missing: unknown;
  for (const executable of executables(uri)) {
    try {
      await execute(executable, cwd, ["--version"]);
      return (...args: string[]) => execute(executable, cwd, args);
    } catch (error) {
      missing = error;
    }
  }
  throw missing;
}

interface Repository {
  gitDirectory: string;
  /** That of the main repository, different in a worktree. */
  commonDirectory: string;
}

class GitBaseline implements BaselineSource {
  current: Baseline = NONE;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];
  private watched: string | undefined;
  private watchers: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  /** Discards the result of a read overtaken by a more recent one. */
  private generation = 0;
  private disposed = false;

  constructor(private readonly document: vscode.TextDocument) {
    this.subscriptions = [
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused) {
          this.scheduleRefresh();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (["git.enabled", "git.path"].some((name) => event.affectsConfiguration(name, document.uri))) {
          this.scheduleRefresh();
        }
      }),
    ];
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    let baseline = NONE;
    try {
      baseline = await this.read();
    } catch (error) {
      console.warn(`Unreadable version at the last commit: ${String(error)}`);
    }
    if (this.disposed || generation !== this.generation || same(this.current, baseline)) {
      return;
    }
    this.current = baseline;
    this.changed.fire();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    [...this.subscriptions, ...this.watchers].forEach((subscription) => subscription.dispose());
    this.changed.dispose();
  }

  private scheduleRefresh(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), RELOAD_DELAY_MS);
  }

  private async read(): Promise<Baseline> {
    const { uri, encoding } = this.document;
    // Neither an untitled document nor a version from a git diff can be compared.
    if (uri.scheme !== "file" || vscode.workspace.getConfiguration("git", uri).get("enabled") === false) {
      return NONE;
    }
    const path = await realpath(uri.fsPath);
    const folder = dirname(path);
    const name = basename(path);
    const git = await runner(uri, folder);

    const located = await git("rev-parse", "--is-inside-work-tree", "--absolute-git-dir", "--git-common-dir");
    const [inside, gitDirectory, commonDirectory] = located.stdout.toString("utf8").split(/\r?\n/);
    if (located.code !== 0 || inside !== "true" || !gitDirectory || !commonDirectory) {
      return NONE;
    }
    this.watch({ gitDirectory, commonDirectory: resolve(folder, commonDirectory) });

    // A repository without commits has no `HEAD`.
    if ((await git("rev-parse", "--quiet", "--verify", "HEAD^{commit}")).code === 0) {
      const tree = await git("--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", name);
      if (tree.code !== 0) {
        return NONE;
      }
      const [entry] = tree.stdout.toString("utf8").split("\0");
      if (entry) {
        const [mode, , blob] = entry.split(/[ \t]/);
        if (!mode?.startsWith("100") || !blob) {
          return NONE;
        }
        if (this.current.kind === "committed" && this.current.blob === blob && this.current.encoding === encoding) {
          return this.current;
        }
        // Without `--filters`, which would launch the programs configured in the repository.
        const content = await git("cat-file", "blob", blob);
        if (content.code !== 0) {
          return NONE;
        }
        const text = await vscode.workspace.decode(content.stdout, { encoding });
        return { kind: "committed", blob, encoding, text };
      }
    }
    // An ignored file would stay “added” forever.
    return (await git("check-ignore", "--quiet", "--", name)).code === 1 ? { kind: "new" } : NONE;
  }

  /** `HEAD` and its log change at each commit and at each branch change. */
  private watch({ gitDirectory, commonDirectory }: Repository): void {
    const identity = JSON.stringify([gitDirectory, commonDirectory]);
    if (this.disposed || this.watched === identity) {
      return;
    }
    this.watched = identity;
    this.watchers.forEach((watcher) => watcher.dispose());
    const targets: [string, string][] = [
      [gitDirectory, "{HEAD,index}"],
      [resolve(gitDirectory, "logs"), "HEAD"],
      [commonDirectory, "packed-refs"],
    ];
    this.watchers = targets.flatMap(([folder, pattern]) => {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(folder), pattern),
      );
      const refresh = () => this.scheduleRefresh();
      return [watcher, watcher.onDidCreate(refresh), watcher.onDidChange(refresh), watcher.onDidDelete(refresh)];
    });
  }
}

const same = (a: Baseline, b: Baseline): boolean =>
  a.kind === "committed" && b.kind === "committed"
    ? a.blob === b.blob && a.encoding === b.encoding
    : a.kind === b.kind;
