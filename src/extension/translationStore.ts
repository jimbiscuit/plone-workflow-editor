import * as vscode from "vscode";
import { decodePo, parsePo, type PoMessage } from "../core/i18n/po";
import {
  ancestorPaths,
  type Catalog,
  pickLanguage,
  type TranslatableEntities,
  translateEntities,
  type TranslationsView,
} from "../core/i18n/translations";

const LANGUAGE_KEY = "translations:language";
/** Un `git checkout` change beaucoup de fichiers à la suite. */
const RELOAD_DELAY_MS = 300;

type Messages = Map<string, PoMessage>;

/** Ce qui a été lu des dossiers `locales` d'un document. */
interface Loaded {
  languages: string[];
  language: string | null;
  localesFolders: string[];
  /** Ceux de la langue affichée seulement. */
  catalogs: Catalog[];
}

interface PoFile {
  uri: vscode.Uri;
  domain: string;
  depth: number;
}

/**
 * Les traductions des documents ouverts, et la langue choisie, commune à tous les
 * éditeurs. Un document partage ses traductions entre la validation et ses graphes.
 */
export class TranslationStore implements vscode.Disposable {
  private readonly languageChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguage = this.languageChanged.event;
  private readonly documents = new Map<string, { translations: DocumentTranslations; users: number }>();
  /** Fichiers déjà analysés, valables tant que leur date et leur taille ne changent pas. */
  private readonly files = new Map<string, { mtime: number; size: number; messages: Messages }>();
  /** Un fichier illisible n'est signalé qu'une fois. */
  private readonly unreadable = new Set<string>();

  constructor(
    private readonly state: vscode.Memento,
    private readonly warn: (message: string) => void = (message) =>
      void vscode.window.showWarningMessage(message),
  ) {}

  get preferredLanguage(): string | undefined {
    const value = this.state.get<unknown>(LANGUAGE_KEY);
    return typeof value === "string" ? value : undefined;
  }

  async setPreferredLanguage(language: string): Promise<void> {
    if (language !== this.preferredLanguage) {
      await this.state.update(LANGUAGE_KEY, language);
      this.languageChanged.fire();
    }
  }

  /** À libérer par `release` : le dernier utilisateur arrête la surveillance. */
  acquire(uri: vscode.Uri): { translations: DocumentTranslations; release: () => void } {
    const id = uri.toString();
    let entry = this.documents.get(id);
    if (!entry) {
      entry = { translations: new DocumentTranslations(this, uri), users: 0 };
      this.documents.set(id, entry);
    }
    const held = entry;
    held.users++;
    let released = false;
    return {
      translations: held.translations,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        if (--held.users === 0 && this.documents.get(id) === held) {
          this.documents.delete(id);
          held.translations.dispose();
        }
      },
    };
  }

  /** `undefined` si le fichier ne peut pas être lu. */
  async read(uri: vscode.Uri): Promise<Messages | undefined> {
    const id = uri.toString();
    try {
      const { mtime, size } = await vscode.workspace.fs.stat(uri);
      const cached = this.files.get(id);
      if (cached?.mtime === mtime && cached.size === size) {
        return cached.messages;
      }
      const messages = parsePo(decodePo(await vscode.workspace.fs.readFile(uri)));
      this.files.set(id, { mtime, size, messages });
      this.unreadable.delete(id);
      return messages;
    } catch (error) {
      if (!this.unreadable.has(id)) {
        this.unreadable.add(id);
        this.warn(`Lecture impossible de ${vscode.workspace.asRelativePath(uri)} : ${String(error)}`);
      }
      return undefined;
    }
  }

  dispose(): void {
    this.documents.forEach(({ translations }) => translations.dispose());
    this.documents.clear();
    this.languageChanged.dispose();
  }
}

/** Les dossiers `locales` d'un `definition.xml`, surveillés tant qu'il est utilisé. */
export class DocumentTranslations {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Après chaque chargement : le premier, puis à chaque changement des `.po` ou de la langue. */
  readonly onDidChange = this.changed.event;
  private loaded: Loaded | undefined;
  /** Écarte le résultat d'un chargement dépassé par un plus récent. */
  private generation = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly watchers = new Map<string, vscode.Disposable>();
  private readonly subscription: vscode.Disposable;
  private disposed = false;

  constructor(
    private readonly store: TranslationStore,
    private readonly uri: vscode.Uri,
  ) {
    this.subscription = store.onDidChangeLanguage(() => void this.reload());
    void this.reload();
  }

  /** `undefined` tant que les `.po` ne sont pas chargés. */
  translate(entities: TranslatableEntities): TranslationsView | undefined {
    if (!this.loaded) {
      return undefined;
    }
    const { languages, language, localesFolders, catalogs } = this.loaded;
    return { languages, language, localesFolders, ...translateEntities(entities, catalogs) };
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.subscription.dispose();
    this.watchers.forEach((watcher) => watcher.dispose());
    this.watchers.clear();
    this.changed.dispose();
  }

  private scheduleReload(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reload(), RELOAD_DELAY_MS);
  }

  private async reload(): Promise<void> {
    const generation = ++this.generation;
    const outdated = () => this.disposed || generation !== this.generation;
    // Ni un document sans titre ni une version d'un diff git n'ont de dossier à lire :
    // sans chargement, aucune traduction n'y est dite introuvable.
    if (this.uri.scheme === "untitled" || this.uri.scheme === "git") {
      return;
    }
    const parents = this.ancestors();
    // Surveillés avant la lecture : un `locales` créé entre-temps ne passe pas inaperçu.
    for (const parent of parents) {
      this.watch(parent, "locales");
    }

    const folders: vscode.Uri[] = [];
    const files = new Map<string, PoFile[]>();
    for (const [depth, parent] of parents.entries()) {
      const locales = vscode.Uri.joinPath(parent, "locales");
      const languages = await list(locales, vscode.FileType.Directory);
      if (!languages) {
        continue;
      }
      folders.push(locales);
      for (const language of languages) {
        const messages = vscode.Uri.joinPath(locales, language, "LC_MESSAGES");
        for (const name of (await list(messages, vscode.FileType.File)) ?? []) {
          if (name.endsWith(".po")) {
            const found = files.get(language) ?? [];
            found.push({ uri: vscode.Uri.joinPath(messages, name), domain: name.slice(0, -3), depth });
            files.set(language, found);
          }
        }
      }
    }
    if (outdated()) {
      return;
    }
    this.watchFolders(folders);

    const languages = [...files.keys()].sort();
    const language = pickLanguage(languages, this.store.preferredLanguage);
    const read = await Promise.all(
      (language === null ? [] : files.get(language)!).map(async ({ uri, domain, depth }) => {
        const messages = await this.store.read(uri);
        return messages ? { file: vscode.workspace.asRelativePath(uri), domain, depth, messages } : undefined;
      }),
    );
    if (outdated()) {
      return;
    }
    this.loaded = {
      languages,
      language,
      localesFolders: folders.map((folder) => vscode.workspace.asRelativePath(folder)),
      catalogs: read.filter((catalog): catalog is Catalog => catalog !== undefined),
    };
    this.changed.fire();
  }

  private ancestors(): vscode.Uri[] {
    const boundary = vscode.workspace.getWorkspaceFolder(this.uri)?.uri.path ?? null;
    return ancestorPaths(this.uri.path, boundary).map((path) => this.uri.with({ path, query: "", fragment: "" }));
  }

  /** Surveille le contenu de ces dossiers, et seulement d'eux. */
  private watchFolders(folders: vscode.Uri[]): void {
    const wanted = new Set(folders.map((folder) => watcherKey(folder, "**")));
    for (const [key, watcher] of this.watchers) {
      if (key.startsWith("** ") && !wanted.has(key)) {
        watcher.dispose();
        this.watchers.delete(key);
      }
    }
    for (const folder of folders) {
      this.watch(folder, "**");
    }
  }

  /** Jamais de surveillance récursive d'un dossier parent : seulement d'un `locales`. */
  private watch(base: vscode.Uri, pattern: "locales" | "**"): void {
    const key = watcherKey(base, pattern);
    if (this.disposed || this.watchers.has(key)) {
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, pattern));
    const reload = () => this.scheduleReload();
    watcher.onDidCreate(reload);
    watcher.onDidChange(reload);
    watcher.onDidDelete(reload);
    this.watchers.set(key, watcher);
  }
}

const watcherKey = (base: vscode.Uri, pattern: string) => `${pattern} ${base.toString()}`;

/** Les noms de ce type dans un dossier, triés ; `undefined` s'il ne peut pas être listé. */
async function list(folder: vscode.Uri, type: vscode.FileType): Promise<string[] | undefined> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(folder);
    // Un champ de bits : un lien symbolique a aussi le type de sa cible.
    return entries
      .filter(([, found]) => (found & type) !== 0)
      .map(([name]) => name)
      .sort();
  } catch {
    return undefined;
  }
}
