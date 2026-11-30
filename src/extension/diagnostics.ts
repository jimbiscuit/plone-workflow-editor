import * as vscode from "vscode";
import type { TranslationsView } from "../core/i18n/translations";
import { buildWorkflow, type Workflow } from "../core/model/dcworkflow";
import { missingTranslations, type Problem, type RuleSettings, type Severity, validate } from "../core/validate/rules";
import { stateKeys, transitionKeys } from "../core/view/workflowView";
import { DEFINITION_VIEW_TYPE, viewTypeForPath } from "../core/viewType";
import { XmlError } from "../core/xml/errors";
import { parseXml, type XmlDocument } from "../core/xml/tree";
import type { DocumentTranslations, TranslationStore } from "./translationStore";

export const VALIDATION_SETTING = "ploneWorkflow.validation.rules";
export const DIAGNOSTIC_SOURCE = "plone-workflow";

const DEBOUNCE_MS = 150;

const SEVERITIES: Record<Severity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
};

/** Les traductions des états et transitions d'un workflow ; `undefined` tant que les `.po` se chargent. */
export function translationsOf(
  workflow: Workflow,
  translations: DocumentTranslations | undefined,
): TranslationsView | undefined {
  const keyed = <T extends { id: string; title: string }>(entities: T[], keys: string[]) =>
    entities.map(({ id, title }, at) => ({ key: keys[at]!, id, title }));
  return translations?.translate({
    states: keyed(workflow.states, stateKeys(workflow)),
    transitions: keyed(workflow.transitions, transitionKeys(workflow)),
  });
}

/** Les anomalies d'un workflow, selon les réglages qui s'appliquent à `uri`. */
export function problemsIn(
  document: XmlDocument,
  workflow: Workflow,
  uri: vscode.Uri,
  translations?: DocumentTranslations,
): Problem[] {
  const settings =
    vscode.workspace.getConfiguration(undefined, uri).get<RuleSettings>(VALIDATION_SETTING) ?? {};
  const translated = translationsOf(workflow, translations);
  return [
    ...validate(document, workflow, settings),
    ...(translated ? missingTranslations(workflow, translated, settings) : []),
  ].sort((a, b) => a.range.start - b.range.start);
}

function read(document: vscode.TextDocument, translations?: DocumentTranslations): Problem[] {
  const parsed = parseXml(document.getText());
  return problemsIn(parsed, buildWorkflow(parsed), document.uri, translations);
}

/** Seuls les fichiers du disque : un diff git montrerait sinon chaque problème deux fois. */
const isValidated = ({ uri }: vscode.TextDocument) =>
  uri.scheme === "file" && viewTypeForPath(uri.path) === DEFINITION_VIEW_TYPE;

const rangeIn = (document: vscode.TextDocument, { start, end }: { start: number; end: number }) =>
  new vscode.Range(document.positionAt(start), document.positionAt(end));

function diagnosticsOf(document: vscode.TextDocument, translations: DocumentTranslations): vscode.Diagnostic[] {
  let problems: Problem[];
  try {
    problems = read(document, translations);
  } catch (error) {
    if (!(error instanceof XmlError)) {
      throw error;
    }
    // Les anciens diagnostics auraient des positions périmées.
    const line = document.lineAt(error.line - 1).range;
    return [diagnostic(line, `XML invalide : ${error.message}`, vscode.DiagnosticSeverity.Error, "invalid-xml")];
  }
  return problems.map(({ range, message, severity, ruleId }) =>
    diagnostic(rangeIn(document, range), message, SEVERITIES[severity], ruleId),
  );
}

function diagnostic(
  range: vscode.Range,
  message: string,
  severity: vscode.DiagnosticSeverity,
  code: string,
): vscode.Diagnostic {
  return Object.assign(new vscode.Diagnostic(range, message, severity), { source: DIAGNOSTIC_SOURCE, code });
}

/** Corrections rapides, recalculées sur le texte du moment. Aucune ne sauvegarde. */
const quickFixes: vscode.CodeActionProvider = {
  provideCodeActions(document, _, context) {
    const ours = context.diagnostics.filter(({ source }) => source === DIAGNOSTIC_SOURCE);
    if (ours.length === 0 || !isValidated(document)) {
      return [];
    }
    let problems: Problem[];
    try {
      problems = read(document);
    } catch (error) {
      if (!(error instanceof XmlError)) {
        throw error;
      }
      return [];
    }
    return problems.flatMap(({ ruleId, range, fix }) => {
      if (!fix) {
        return [];
      }
      const target = rangeIn(document, range);
      const fixed = ours.find((candidate) => candidate.code === ruleId && candidate.range.isEqual(target));
      if (!fixed) {
        return [];
      }
      const edit = new vscode.WorkspaceEdit();
      for (const { start, end, newText } of fix.edits) {
        edit.replace(document.uri, rangeIn(document, { start, end }), newText);
      }
      const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
      return [Object.assign(action, { edit, diagnostics: [fixed] })];
    });
  },
};

/**
 * Valide chaque `definition.xml` ouvert, avec ou sans graphe : onglet Problèmes,
 * soulignement et corrections rapides.
 */
export function registerDiagnostics(translationStore: TranslationStore): vscode.Disposable {
  const collection = vscode.languages.createDiagnosticCollection("ploneWorkflow");
  const timers = new Map<string, NodeJS.Timeout>();

  /** Les traductions des documents validés, libérées à leur fermeture. */
  const held = new Map<string, { translations: DocumentTranslations; dispose: () => void }>();
  const translationsFor = (document: vscode.TextDocument): DocumentTranslations => {
    const id = document.uri.toString();
    let entry = held.get(id);
    if (!entry) {
      const { translations, release } = translationStore.acquire(document.uri);
      const subscription = translations.onDidChange(() => refresh(document));
      entry = {
        translations,
        dispose: () => {
          subscription.dispose();
          release();
        },
      };
      held.set(id, entry);
    }
    return entry.translations;
  };

  const cancel = (document: vscode.TextDocument) => {
    clearTimeout(timers.get(document.uri.toString()));
    timers.delete(document.uri.toString());
  };
  const refresh = (document: vscode.TextDocument) => {
    cancel(document);
    if (isValidated(document)) {
      collection.set(document.uri, diagnosticsOf(document, translationsFor(document)));
    }
  };
  const refreshAll = () => vscode.workspace.textDocuments.forEach(refresh);

  const subscriptions = [
    collection,
    vscode.workspace.onDidOpenTextDocument(refresh),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length > 0 && isValidated(document)) {
        cancel(document);
        timers.set(document.uri.toString(), setTimeout(() => refresh(document), DEBOUNCE_MS));
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      cancel(document);
      collection.delete(document.uri);
      held.get(document.uri.toString())?.dispose();
      held.delete(document.uri.toString());
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(VALIDATION_SETTING)) {
        refreshAll();
      }
    }),
    // Sans filtre : le motif de VS Code, contrairement à `isValidated`, tient compte de la casse.
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, quickFixes, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    new vscode.Disposable(() => {
      timers.forEach((timer) => clearTimeout(timer));
      held.forEach((entry) => entry.dispose());
      held.clear();
    }),
  ];
  refreshAll();
  return vscode.Disposable.from(...subscriptions);
}
