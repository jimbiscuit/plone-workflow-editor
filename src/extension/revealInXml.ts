import * as vscode from "vscode";
import { buildWorkflow } from "../core/model/dcworkflow";
import { type EntityRef, locate } from "../core/view/workflowView";
import { XmlError } from "../core/xml/errors";
import { type Element, parseXml, type XmlDocument } from "../core/xml/tree";

/** Opens the XML next to the graph, with the designated element selected. */
export const revealInXml = (document: vscode.TextDocument, ref: EntityRef): Promise<void> =>
  revealElement(document, (parsed) => locate(buildWorkflow(parsed), ref));

/** On invalid XML, shows the line in error. `find` may throw an `XmlError`. */
export async function revealElement(
  document: vscode.TextDocument,
  find: (parsed: XmlDocument) => Element | undefined,
): Promise<void> {
  // The current text is re-read: offsets coming from the webview could be stale.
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
    void vscode.window.showWarningMessage("This element no longer exists in the XML.");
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
  // The start of the element at the top: a state often takes more than one screen.
  editor.revealRange(range, vscode.TextEditorRevealType.AtTop);
}
