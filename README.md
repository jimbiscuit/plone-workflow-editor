# Plone Workflow Editor

VS Code extension that displays a Plone workflow (DCWorkflow) as an editable graph. Each change only touches the relevant lines of the XML: the file is never re-serialized.

## What it does

- **`workflows/<id>/definition.xml`**: graph of states and transitions, with search and rearrangement, editing in panels, a filterable states × permissions matrix with copy-paste, a role grid for a state, a problems table, paths between two states, PO translations and marks showing the differences with the last commit.
- **`workflows.xml`**: which workflow is bound to which content type, creation and deletion of a workflow.
- **Validation**: VS Code Problems tab, underlining in the XML, quick fixes and alerts on the graph, for each open `definition.xml`.

The text editor remains the default editor. To open the graph, use “Open in Workflow Editor” in the title bar of the XML editor.

The extension never saves an open file, and each action is undone in one go. Two actions on workflows also act on disk at once: creating one writes a new `definition.xml`; deleting one permanently deletes its `workflows/<id>/` folder, after a confirmation. Undo does not change these files.

It requires VS Code 1.100 or later, and a trusted folder (it runs `git`).

## Installation

```sh
pnpm install
pnpm run package
code --install-extension plone-workflow-editor-0.0.1.vsix
```

## Development

| Command | Purpose |
| --- | --- |
| `pnpm run build` | builds the extension (esbuild) and the webview (Vite) |
| `pnpm run watch` | rebuilds on each change |
| `pnpm run typecheck` | checks types (esbuild does not) |
| `pnpm test` | unit tests (vitest) |
| `pnpm run test:integration` | tests in a real VS Code; `VSCODE_TEST_VERSION` chooses the version |

In VS Code, F5 runs “Run Extension”.

- `src/core/`: pure TypeScript, with no dependency on `vscode` (lossless parser, model, edits, validation).
- `src/extension/`: the custom editors and the exchanges with VS Code.
- `webview/`: the React interface.
- `test/fixtures/real/`: real files, compared byte by byte. `.gitattributes` forbids git from converting their line endings.

## Settings

- `ploneWorkflow.layout.mode`: where state positions are stored. `workspaceState` (default), `auto` (layout recomputed at each opening) or `file` (`definition.layout.json` next to the XML).
- `ploneWorkflow.validation.rules`: severity of each rule (`error`, `warning`, `info` or `off`). VS Code suggests the list of rules.

## Documentation

[`docs/plan.md`](docs/plan.md) describes the architecture, the behavior choices and the **known limitations**.
