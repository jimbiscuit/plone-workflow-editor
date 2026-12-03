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
 * What VS Code does with the BOM and line endings when it applies an edit from the
 * primitives. These observations condition the “byte for byte” guarantee of J3:
 * if VS Code changes behavior, this test must fail.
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
    assert.equal(saved, content.replace('"avant"', '"après"'), `${name}: saved file`);
    console.log(`ok - ${name}: an edit only changes the targeted value`);
  }

  // A single LF line ending in the middle of CRLF lines.
  const mixed = lines.join("\r\n").replace("</state>\r\n", "</state>\n");
  const { text, saved } = await editThroughVsCode(join(directory, "mixed.xml"), mixed);
  const uniform = lines.join("\r\n");
  assert.equal(text, uniform, "mixed line endings: getText()");
  assert.equal(saved, uniform.replace('"avant"', '"après"'), "mixed line endings: saved file");
  console.log("ok - mixed line endings: VS Code makes them uniform (known limitation, noted for J3)");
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
