import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import type { ExtensionToWebview, WebviewToExtension } from "../../src/core/protocol";
import { DEFINITION_VIEW_TYPE } from "../../src/core/viewType";
import type { ExtensionApi } from "../../src/extension/extension";
import { LayoutStore } from "../../src/extension/layoutStore";
import { TranslationStore } from "../../src/extension/translationStore";
import type { EditorHost, RenderedEvent } from "../../src/extension/webviewHtml";
import { WorkflowEditorProvider } from "../../src/extension/workflowEditor";
import { WorkflowsEditorProvider } from "../../src/extension/workflowsEditor";

/** Compilé dans dist/test/. */
const FIXTURES = resolve(__dirname, "..", "..", "test/fixtures/real");
const TIMEOUT_MS = 20_000;

const git = (folder: string, ...args: string[]): void => {
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: folder, stdio: "pipe" },
  );
};

const commit = (folder: string, message: string) => {
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", message);
};

const wait = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

async function until(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await wait(50);
  }
}

const memento = (): vscode.Memento => {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => void values.set(key, value),
  } as vscode.Memento;
};

type Changes = Extract<ExtensionToWebview, { type: "changes" | "workflowsChanges" }>;

/** Un éditeur dont la webview est remplacée par la liste des messages reçus. */
async function open(directory: string, file: string) {
  const host: EditorHost = {
    extensionUri: vscode.Uri.file(directory),
    webviewReady: new vscode.EventEmitter(),
    rendered: new vscode.EventEmitter(),
  };
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const sent: ExtensionToWebview[] = [];
  const received = new vscode.EventEmitter<WebviewToExtension>();
  const disposed = new vscode.EventEmitter<void>();
  const webview = {
    options: {},
    html: "",
    cspSource: "test:",
    asWebviewUri: (uri: vscode.Uri) => uri,
    postMessage: async (message: ExtensionToWebview) => (sent.push(message), true),
    onDidReceiveMessage: received.event,
  };
  const panel = {
    webview,
    visible: true,
    onDidDispose: disposed.event,
    onDidChangeViewState: new vscode.EventEmitter().event,
  } as unknown as vscode.WebviewPanel;
  const provider = file.endsWith("workflows.xml")
    ? new WorkflowsEditorProvider(host)
    : new WorkflowEditorProvider(
        host,
        new LayoutStore(memento()),
        new TranslationStore(memento()),
        new WorkflowsEditorProvider(host),
      );
  provider.resolveCustomTextEditor(document, panel);
  received.fire({ type: "ready" });

  const all = (): Changes[] =>
    sent.filter((message): message is Changes => message.type === "changes" || message.type === "workflowsChanges");
  /** Les dernières différences envoyées ; `undefined` si aucune ne l'a été. */
  const latest = () => all().at(-1)?.changes;
  const replace = async (search: string, text: string) => {
    const offset = document.getText().indexOf(search);
    assert.ok(offset >= 0, `« ${search} » introuvable`);
    const edit = new vscode.WorkspaceEdit();
    const range = new vscode.Range(document.positionAt(offset), document.positionAt(offset + search.length));
    edit.replace(document.uri, range, text);
    assert.ok(await vscode.workspace.applyEdit(edit));
  };
  return {
    document,
    sent,
    all,
    latest,
    replace,
    ready: () => received.fire({ type: "ready" }),
    close: () => disposed.fire(),
  };
}

const XML = `<?xml version="1.0"?>
<dc-workflow workflow_id="w" initial_state="a">
 <state state_id="a" title="A">
  <exit-transition transition_id="go"/>
 </state>
 <state state_id="b" title="B"/>
 <transition transition_id="go" new_state="b" trigger="USER"/>
</dc-workflow>
`;

async function write(folder: string, name: string, content: string): Promise<string> {
  const file = join(folder, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

async function repository(directory: string, name: string): Promise<string> {
  const folder = join(directory, "git", name);
  await mkdir(folder, { recursive: true });
  git(folder, "init", "--quiet", "--initial-branch=main");
  return folder;
}

const modifiedStates = (changes: unknown): string[] =>
  Object.keys((changes as { states?: object } | null | undefined)?.states ?? {});

/** Les marques suivent le dernier commit : ni l'enregistrement ni la mise en forme ne les changent. */
async function checkCycle(directory: string): Promise<void> {
  const folder = await repository(directory, "cycle");
  // Le dépôt est au-dessus du dossier du fichier, comme dans un paquet Plone.
  const name = "src/profiles/default/workflows/w/definition.xml";
  const file = await write(folder, name, XML);
  commit(folder, "initial");

  const editor = await open(directory, file);
  await wait(1500);
  assert.deepEqual(editor.all(), [], "rien à envoyer sans différence");

  await editor.replace('title="B"', 'title="B2"');
  await until(() => modifiedStates(editor.latest()).includes("b"), "l'état modifié n'est pas signalé");
  await editor.document.save();
  await wait(800);
  assert.deepEqual(modifiedStates(editor.latest()), ["b"], "l'enregistrement ne doit rien effacer");

  const sent = editor.all().length;
  editor.ready();
  await until(() => editor.all().length > sent, "une webview recréée doit retrouver les marques");

  git(folder, "add", "--all");
  await wait(800);
  assert.deepEqual(modifiedStates(editor.latest()), ["b"], "l'indexation ne doit rien changer");
  commit(folder, "titre");
  await until(() => editor.latest() === null, "les marques doivent disparaître après un commit");

  // Sans toucher au fichier ouvert : seul `HEAD` change.
  git(folder, "reset", "--quiet", "--soft", "HEAD~1");
  await until(() => modifiedStates(editor.latest()).includes("b"), "le retour au commit précédent n'est pas vu");
  commit(folder, "titre");
  await until(() => editor.latest() === null, "second commit non vu");

  const count = editor.all().length;
  await editor.replace('title="A"', "title='A'");
  await wait(800);
  assert.equal(editor.all().length, count, "la mise en forme ne doit rien marquer");
  await editor.document.save();
  editor.close();
  console.log("ok - les marques suivent le dernier commit, malgré les enregistrements");
}

async function checkCases(directory: string): Promise<void> {
  const added = (changes: unknown) => (changes as { workflow?: { kind: string } } | null)?.workflow?.kind;
  const silent = async (file: string, message: string) => {
    const editor = await open(directory, file);
    await wait(1500);
    assert.deepEqual(editor.all(), [], message);
    editor.close();
  };
  const allAdded = async (file: string, message: string) => {
    const editor = await open(directory, file);
    await until(() => added(editor.latest()) === "added", message);
    editor.close();
  };

  await silent(await write(join(directory, "no-git"), "definition.xml", XML), "hors dépôt, aucune marque");

  const unborn = await repository(directory, "unborn");
  await allAdded(await write(unborn, "definition.xml", XML), "sans aucun commit, tout est ajouté");

  const folder = await repository(directory, "cases");
  await write(folder, ".gitignore", "ignored/\n");
  await write(folder, "invalid/definition.xml", "<dc-workflow>");
  commit(folder, "initial");
  await allAdded(await write(folder, "untracked/[a]/definition.xml", XML), "un fichier non suivi est ajouté");
  await silent(await write(folder, "ignored/definition.xml", XML), "un fichier ignoré n'a aucune marque");
  await silent(await write(folder, "invalid/definition.xml", XML), "un XML invalide au commit ne marque rien");

  const crlf = await repository(directory, "crlf");
  git(crlf, "config", "core.autocrlf", "true");
  const file = await write(crlf, "definition.xml", "﻿" + XML.replace(/\n/g, "\r\n"));
  commit(crlf, "initial");
  await silent(file, "les fins de ligne converties par git ne marquent rien");

  const main = await repository(directory, "main");
  await write(main, "definition.xml", XML);
  commit(main, "initial");
  const worktree = join(directory, "git", "worktree");
  git(main, "worktree", "add", "--quiet", "-b", "other", worktree);
  const editor = await open(directory, join(worktree, "definition.xml"));
  await editor.replace('title="B"', 'title="B2"');
  await until(() => modifiedStates(editor.latest()).includes("b"), "worktree : modification non signalée");
  await editor.document.save();
  commit(worktree, "titre");
  await until(() => editor.latest() === null, "worktree : commit non vu");
  editor.close();
  console.log("ok - hors dépôt, non suivi, ignoré, sans commit, CRLF, XML invalide et worktree");
}

async function checkWorkflowsFile(directory: string): Promise<void> {
  const folder = await repository(directory, "tool");
  const file = await write(folder, "workflows.xml", await readFile(join(FIXTURES, "workflows.xml"), "utf8"));
  commit(folder, "initial");
  const editor = await open(directory, file);
  await wait(1500);
  assert.deepEqual(editor.all(), []);
  await editor.replace("</bindings>", '<type type_id="Nouveau"/>\n </bindings>');
  await until(() => Boolean(editor.latest()), "workflows.xml : ajout non signalé");
  assert.deepEqual(editor.latest(), {
    declarations: {},
    deletedDeclarations: [],
    types: { Nouveau: { kind: "added", before: null } },
    deletedTypes: [],
    defaultChain: null,
  });
  await editor.document.save();
  commit(folder, "type");
  await until(() => editor.latest() === null, "workflows.xml : commit non vu");
  editor.close();
  console.log("ok - workflows.xml a ses marques");
}

/** Dans une vraie webview, les éléments supprimés ne comptent pas parmi ceux du graphe. */
async function checkWebview(api: ExtensionApi, directory: string): Promise<void> {
  const folder = await repository(directory, "webview");
  const name = "workflows/w/definition.xml";
  const file = await write(folder, name, XML);
  commit(folder, "initial");
  await writeFile(file, XML.replace(' <state state_id="b" title="B"/>\n', "").replace(' new_state="b"', ' new_state=""'));
  const uri = vscode.Uri.file(file);

  const renders: RenderedEvent[] = [];
  const subscription = api.onDidRender((event) => {
    if (event.uri.toString() === uri.toString()) {
      renders.push(event);
    }
  });
  await vscode.commands.executeCommand("vscode.openWith", uri, DEFINITION_VIEW_TYPE);
  await until(() => renders.length > 0, "le graphe ne s'affiche pas");
  await wait(1500);
  subscription.dispose();
  assert.deepEqual(
    renders.map(({ nodes, edges }) => [nodes, edges]),
    [[1, 1]],
  );
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  console.log("ok - le graphe ne compte pas les éléments supprimés");
}

export async function checkChanges(api: ExtensionApi, directory: string): Promise<void> {
  await checkCycle(directory);
  await checkCases(directory);
  await checkWorkflowsFile(directory);
  await checkWebview(api, directory);
}
