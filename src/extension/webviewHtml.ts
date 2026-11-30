import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { ExtensionToWebview, WebviewToExtension } from "../core/protocol";
import type { ViewType } from "../core/viewType";

export interface WebviewReadyEvent {
  uri: vscode.Uri;
  viewType: ViewType;
}

export interface RenderedEvent {
  uri: vscode.Uri;
  nodes: number;
  edges: number;
}

export interface EditorHost {
  extensionUri: vscode.Uri;
  webviewReady: vscode.EventEmitter<WebviewReadyEvent>;
  rendered: vscode.EventEmitter<RenderedEvent>;
}

/**
 * Initialise la webview d'un éditeur personnalisé. `handle` reçoit aussi chaque
 * message, `ready` après l'envoi de `init`. Ne modifie jamais le document.
 */
export function setupWebview(
  host: EditorHost,
  viewType: ViewType,
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel,
  handle?: (message: WebviewToExtension) => Promise<void>,
): void {
  const root = vscode.Uri.joinPath(host.extensionUri, "dist", "webview");
  const { webview } = panel;
  webview.options = { enableScripts: true, localResourceRoots: [root] };

  const subscription = webview.onDidReceiveMessage(async (message: WebviewToExtension) => {
    switch (message.type) {
      case "ready": {
        const init: ExtensionToWebview = {
          type: "init",
          viewType,
          fileName: vscode.workspace.asRelativePath(document.uri),
        };
        await webview.postMessage(init);
        host.webviewReady.fire({ uri: document.uri, viewType });
        break;
      }
      case "openAsXml":
        await vscode.commands.executeCommand("vscode.openWith", document.uri, "default");
        break;
    }
    await handle?.(message);
  });
  panel.onDidDispose(() => subscription.dispose());

  // L'écoute doit être en place avant de charger la page, qui envoie `ready`.
  webview.html = renderHtml(webview, root, viewType);
}

function renderHtml(webview: vscode.Webview, root: vscode.Uri, viewType: ViewType): string {
  const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(root, "assets", name));
  const nonce = randomBytes(16).toString("base64");
  // 'unsafe-inline' pour les styles : React Flow positionne les nœuds avec `style`.
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset("index.css")}">
</head>
<body>
  <div id="root" data-view-type="${viewType}"></div>
  <script type="module" nonce="${nonce}" src="${asset("index.js")}"></script>
</body>
</html>`;
}
