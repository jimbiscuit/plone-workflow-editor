import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { applyEdits, setAttr } from "../../src/core/edit/primitives";
import { parseXml } from "../../src/core/xml/tree";

const BOM = "﻿";

const lines = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<dc-workflow workflow_id="demo">',
  ' <state state_id="a" title="avant">',
  " </state>",
  "</dc-workflow>",
  "",
];

/**
 * Ce que VS Code fait du BOM et des fins de ligne quand il applique une édition
 * des primitives. Ces observations conditionnent la garantie « à l'octet près »
 * de la J3 : si VS Code change de comportement, ce test doit échouer.
 */
export async function checkEncoding(directory: string): Promise<void> {
  for (const [name, content] of [
    ["lf", lines.join("\n")],
    ["crlf", lines.join("\r\n")],
    ["bom-crlf", BOM + lines.join("\r\n")],
    ["bom-lf", BOM + lines.join("\n")],
  ] as const) {
    const { text, saved } = await editThroughVsCode(join(directory, `${name}.xml`), content);
    assert.equal(text, content.replace(BOM, ""), `${name} : getText()`);
    assert.equal(saved, content.replace('"avant"', '"après"'), `${name} : fichier sauvegardé`);
    console.log(`ok - ${name} : une édition ne change que la valeur visée`);
  }

  // Une seule fin de ligne LF au milieu de lignes CRLF.
  const mixed = lines.join("\r\n").replace("</state>\r\n", "</state>\n");
  const { text, saved } = await editThroughVsCode(join(directory, "mixed.xml"), mixed);
  const uniform = lines.join("\r\n");
  assert.equal(text, uniform, "fins de ligne mélangées : getText()");
  assert.equal(saved, uniform.replace('"avant"', '"après"'), "fins de ligne mélangées : fichier sauvegardé");
  console.log("ok - fins de ligne mélangées : VS Code les uniformise (limite connue, notée pour la J3)");
}

async function editThroughVsCode(file: string, content: string): Promise<{ text: string; saved: string }> {
  await writeFile(file, content);
  const uri = vscode.Uri.file(file);
  const document = await vscode.workspace.openTextDocument(uri);
  const text = document.getText();

  const parsed = parseXml(text);
  const edits = setAttr(parsed.root.children[0]!, "title", "après");
  const workspaceEdit = new vscode.WorkspaceEdit();
  for (const { start, end, newText } of edits) {
    const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
    workspaceEdit.replace(uri, range, newText);
  }
  assert.ok(await vscode.workspace.applyEdit(workspaceEdit));
  assert.equal(document.getText(), applyEdits(text, edits));
  assert.ok(await document.save());

  return { text, saved: new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFile(file)) };
}
