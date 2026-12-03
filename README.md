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
code --install-extension plone-workflow-editor-0.1.0.vsix
```

`pnpm run package` also bumps the version (see [Releasing](#releasing)), so the file name above follows the current version.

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

## Releasing

`pnpm run package` computes the next version from the [Conventional Commits](https://www.conventionalcommits.org) made since the last `v*` tag (or, before the first tag, since the commit that set the current version):

| Commits since the last release | New version |
| --- | --- |
| `feat!:`, `fix!:` or a `BREAKING CHANGE:` footer | major (minor while the version is 0.x) |
| `feat:` | minor |
| `fix:`, `perf:` | patch |
| only `docs:`, `chore:`, `test:`, `refactor:`… or unprefixed messages | none: the current version is packaged again |

Commit messages are written in English, as `type(scope): subject`. The highest level wins. When the version changes, the script updates `package.json` and the file name above, adds a section to `CHANGELOG.md` (breaking changes, features, fixes and performance commits since the last release), commits `chore(release): X.Y.Z` and creates the tag `vX.Y.Z`. It does not push: run `git push --follow-tags` yourself. Pushing the tag starts the `Release` GitHub workflow (`.github/workflows/release.yml`), which runs the tests, builds the `.vsix` and creates a GitHub Release with that version's changelog section as notes and the `.vsix` attached. It refuses to bump if the working tree has uncommitted changes, before building. `node scripts/release.mjs --dry-run` shows the next version without changing anything.

## Settings

- `ploneWorkflow.layout.mode`: where state positions are stored. `workspaceState` (default), `auto` (layout recomputed at each opening) or `file` (`definition.layout.json` next to the XML).
- `ploneWorkflow.validation.rules`: severity of each rule (`error`, `warning`, `info` or `off`). VS Code suggests the list of rules.

## Documentation

[`docs/plan.md`](docs/plan.md) describes the architecture, the behavior choices and the **known limitations**.
