import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { DIAGNOSTIC_SOURCE, VALIDATION_SETTING } from "../../src/extension/diagnostics";

/** Compiled into dist/test/. */
const FIXTURE = resolve(__dirname, "..", "..", "test/fixtures/real/article127_workflow/definition.xml");
const TIMEOUT_MS = 30_000;

const { Error: ERROR, Warning: WARNING, Information: INFORMATION } = vscode.DiagnosticSeverity;

type Expected = [line: number, code: string, severity: vscode.DiagnosticSeverity];

const ALL: Expected[] = [
  // No `locales` folder near the copy: a single problem, on the workflow.
  [2, "missing-translation", ERROR],
  [27, "missing-permission-map", WARNING],
  [81, "duplicate-role", WARNING],
  [149, "undeclared-permission", ERROR],
  [316, "unknown-transition", ERROR],
  [1197, "unknown-transition", ERROR],
  [1345, "isolated-state", WARNING],
  [1946, "orphan-transition", WARNING],
];

const ours = (uri: vscode.Uri) =>
  vscode.languages
    .getDiagnostics(uri)
    .filter(({ source }) => source === DIAGNOSTIC_SOURCE)
    .sort((a, b) => a.range.start.compareTo(b.range.start));

const summary = (uri: vscode.Uri): Expected[] =>
  ours(uri).map(({ range, code, severity }) => [range.start.line + 1, String(code), severity]);

/** Diagnostics follow the text with a delay: we wait for the wanted state. */
async function expectDiagnostics(uri: vscode.Uri, expected: Expected[]): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (JSON.stringify(summary(uri)) !== JSON.stringify(expected) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.deepEqual(summary(uri), expected);
}

/** Applies the quick fix offered on the `code` diagnostic. */
async function applyQuickFix(uri: vscode.Uri, code: string, title: string): Promise<void> {
  const diagnostic = ours(uri).find((candidate) => candidate.code === code)!;
  const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    "vscode.executeCodeActionProvider",
    uri,
    diagnostic.range,
    vscode.CodeActionKind.QuickFix.value,
  );
  const action = actions.find((candidate) => candidate.title === title);
  assert.ok(action?.edit, `fix “${title}” missing: ${actions.map((a) => a.title).join(", ")}`);
  assert.ok(await vscode.workspace.applyEdit(action.edit));
}

/** The raw text of a real workflow is validated, without a graph. */
export async function checkDiagnostics(directory: string): Promise<void> {
  const original = await readFile(FIXTURE, "utf8");
  const file = join(directory, "diagnostics", "workflows", "article127_workflow", "definition.xml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, original);
  const uri = vscode.Uri.file(file);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  const setRules = (rules: Record<string, string> | undefined) =>
    vscode.workspace.getConfiguration().update(VALIDATION_SETTING, rules, vscode.ConfigurationTarget.Global);

  try {
    await expectDiagnostics(uri, ALL);
    console.log("ok - the XML of article127 gets its seven diagnostics");

    // Line 81: the duplicate role, removed with its line.
    const lines = original.split("\n");
    await applyQuickFix(uri, "duplicate-role", "Remove the duplicate role “Reader”");
    lines.splice(80, 1);
    assert.equal(document.getText(), lines.join("\n"));
    const withoutRole = ALL.filter(([, code]) => code !== "duplicate-role").map(
      ([line, code, severity]): Expected => [line > 81 ? line - 1 : line, code, severity],
    );
    await expectDiagnostics(uri, withoutRole);

    await applyQuickFix(uri, "undeclared-permission", "Replace with “urban: Add CODT_Inquiry”");
    lines[147] = lines[147]!.replace("CODT_CODT_", "CODT_");
    assert.equal(document.getText(), lines.join("\n"));
    const fixed = withoutRole.filter(
      ([, code]) => code !== "undeclared-permission" && code !== "missing-permission-map",
    );
    await expectDiagnostics(uri, fixed);
    assert.ok(document.isDirty);
    assert.equal(await readFile(file, "utf8"), original, "a fix must not save");
    console.log("ok - both quick fixes only change the targeted lines, without saving");

    await setRules({ "unknown-transition": "off", "orphan-transition": "info" });
    await expectDiagnostics(
      uri,
      fixed
        .filter(([, code]) => code !== "unknown-transition")
        .map(([line, code, severity]) => [line, code, code === "orphan-transition" ? INFORMATION : severity]),
    );
    await setRules(undefined);
    await expectDiagnostics(uri, fixed);
    console.log("ok - the rule setting applies to open documents");

    const broken = new vscode.WorkspaceEdit();
    broken.insert(uri, new vscode.Position(1, 0), "</cassé>\n");
    assert.ok(await vscode.workspace.applyEdit(broken));
    await expectDiagnostics(uri, [[2, "invalid-xml", ERROR]]);
    const repair = new vscode.WorkspaceEdit();
    repair.delete(uri, new vscode.Range(1, 0, 2, 0));
    assert.ok(await vscode.workspace.applyEdit(repair));
    await expectDiagnostics(uri, fixed);
    console.log("ok - invalid XML replaces the diagnostics with the faulty line, then they come back");
  } finally {
    await setRules(undefined);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}
