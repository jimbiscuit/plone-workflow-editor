import * as vscode from "vscode";
import { buildWorkflow } from "../core/model/dcworkflow";
import { type EntityRef, locate } from "../core/view/workflowView";
import { XmlError } from "../core/xml/errors";
import { type Element, parseXml, type XmlDocument } from "../core/xml/tree";

/** Ouvre le XML à côté du graphe, avec l'élément désigné sélectionné. */
export const revealInXml = (document: vscode.TextDocument, ref: EntityRef): Promise<void> =>
  revealElement(document, (parsed) => locate(buildWorkflow(parsed), ref));

/** Sur un XML invalide, montre la ligne en erreur. `find` peut lever une `XmlError`. */
export async function revealElement(
  document: vscode.TextDocument,
  find: (parsed: XmlDocument) => Element | undefined,
): Promise<void> {
  // Le texte courant est relu : des offsets venus de la webview pourraient être périmés.
  let element;
  try {
    element = find(parseXml(document.getText()));
  } catch (error) {
    if (!(error instanceof XmlError)) {
      throw error;
    }
    await showXml(document, document.lineAt(error.line - 1).range);
    return;
  }
  if (!element) {
    void vscode.window.showWarningMessage("Cet élément n'existe plus dans le XML.");
    return;
  }
  await showXml(
    document,
    new vscode.Range(document.positionAt(element.start), document.positionAt(element.end)),
  );
}

async function showXml(document: vscode.TextDocument, range: vscode.Range): Promise<void> {
  const visible = vscode.window.visibleTextEditors.find((editor) => editor.document === document);
  const editor = await vscode.window.showTextDocument(document, {
    viewColumn: visible?.viewColumn ?? vscode.ViewColumn.Beside,
  });
  editor.selection = new vscode.Selection(range.start, range.end);
  // Le début de l'élément en haut : un état occupe souvent plus d'un écran.
  editor.revealRange(range, vscode.TextEditorRevealType.AtTop);
}
