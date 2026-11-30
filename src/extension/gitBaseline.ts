// La version d'un fichier au dernier commit, lue avec la commande `git`. L'API de
// l'extension Git intégrée dépend des dépôts qu'elle a détectés : avec ses réglages
// par défaut, un dépôt parent ou imbriqué (buildout) peut lui échapper.

import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import * as vscode from "vscode";

const RELOAD_DELAY_MS = 300;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * `none` : rien à comparer (hors dépôt, fichier ignoré, git indisponible).
 * `new` : le fichier n'est pas dans le dernier commit.
 */
export type Baseline =
  | { kind: "none" }
  | { kind: "new" }
  | { kind: "committed"; blob: string; encoding: string; text: string };

export interface BaselineSource extends vscode.Disposable {
  /** `none` tant que la première lecture n'a pas abouti. */
  readonly current: Baseline;
  /** Après un commit, un changement de branche… seulement si `current` change. */
  readonly onDidChange: vscode.Event<void>;
  /** Relit au cas où un changement aurait échappé à la surveillance. */
  refresh(): Promise<void>;
}

export type BaselineFactory = (document: vscode.TextDocument) => BaselineSource;

export const gitBaseline: BaselineFactory = (document) => new GitBaseline(document);

const NONE: Baseline = { kind: "none" };

interface Result {
  /** Code de sortie de git. */
  code: number;
  stdout: Buffer;
}

/** Les exécutables à essayer : le réglage de l'extension Git, sinon celui du `PATH`. */
function executables(uri: vscode.Uri): string[] {
  const setting = vscode.workspace.getConfiguration("git", uri).get<string | string[] | null>("path");
  const paths = [setting ?? []].flat().filter(Boolean);
  return paths.length > 0 ? paths : ["git"];
}

function execute(executable: string, cwd: string, args: string[]): Promise<Result> {
  // `core.fsmonitor` désigne un programme : la configuration d'un dépôt ne doit rien lancer.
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
  /** Celui du dépôt principal, différent dans un worktree. */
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
  /** Écarte le résultat d'une lecture dépassée par une plus récente. */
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
      console.warn(`Version au dernier commit illisible : ${String(error)}`);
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
    // Ni un document sans titre ni une version d'un diff git ne se comparent.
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

    // Un dépôt sans commit n'a pas de `HEAD`.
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
        // Sans `--filters`, qui lancerait les programmes configurés dans le dépôt.
        const content = await git("cat-file", "blob", blob);
        if (content.code !== 0) {
          return NONE;
        }
        const text = await vscode.workspace.decode(content.stdout, { encoding });
        return { kind: "committed", blob, encoding, text };
      }
    }
    // Un fichier ignoré resterait « ajouté » pour toujours.
    return (await git("check-ignore", "--quiet", "--", name)).code === 1 ? { kind: "new" } : NONE;
  }

  /** `HEAD` et son journal changent à chaque commit et à chaque changement de branche. */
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
