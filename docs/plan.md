# Plan: Plone workflow node editor (VS Code extension)

## Context

The spec `docs/Plone workflow node editor (VS Code extension).md` (from the brainstorming of 2026-11-27) describes a VS Code extension that displays a DCWorkflow `definition.xml` as an editable graph. Each change must only touch the relevant lines. The repository only contains this spec: the project starts from scratch.

Decisions made for this plan:
- **Scope**: the whole project, split into deliverable milestones.
- **Parser**: homemade lossless tokenizer (no `@xml-tools/parser`).
- **Fixtures**: the real files (four `definition.xml`, including `article127_workflow`, and one `workflows.xml`) are in `test/fixtures/real/`, copied from `docs/exemple/`. A small handwritten fixture covers what they do not contain.

Architecture principle (from the spec): `CustomTextEditorProvider`. The text of the `TextDocument` is the **only source of truth**. Each action in the graph produces targeted `TextEdit`s, applied through a single `WorkspaceEdit`. This gives, without extra effort, undo/redo, the “unsaved” indicator, the git diff and opening the raw XML side by side. The XML is never re-serialized.

## Repository structure

```
package.json            # extension manifest (customEditors, commands, settings)
tsconfig.json, esbuild.mjs, vitest.config.ts
src/
  core/                 # pure TypeScript, no dependency on vscode: testable with vitest
    xml/tokenizer.ts    # text → tokens with offsets
    xml/tree.ts         # tokens → lossless tree
    model/dcworkflow.ts # tree → Workflow model (states, transitions, permissions…)
    model/workflows.ts  # tree → model of workflows.xml (types ↔ workflows)
    edit/primitives.ts  # setAttr, setText, insertChild, removeElement → TextEdit[]
    edit/operations.ts  # business operations → TextEdit[] (through the primitives)
    edit/permissions.ts # permission-maps and managed permissions
    edit/shared.ts      # utilities common to the operations
    edit/workflowsOperations.ts # edits of workflows.xml (types and declarations)
    edit/newWorkflow.ts # definition.xml of a new workflow: skeleton or copy
    validate/rules.ts   # rules → Problem[] (with text ranges and fixes)
    view/workflowView.ts # model → view sent to the webview (keys, arrows, ghosts)
    view/permissions.ts # matrix, clipboard and paste rules
    view/paths.ts       # paths between two states
    view/problemsTable.ts # filters and grouping of the problems table
    view/workflowsView.ts # workflows.xml → view sent to the webview, sorted by workflow
    view/graphSearch.ts   # search in the graph and nodes to frame
    view/text.ts          # text comparison ignoring case and accents
    i18n/               # reading of .po files and lookup of translations
    diff/               # differences with the last commit, and their merge for display
    layout/             # placement, definition.layout.json and arrow geometry
    protocol.ts         # webview ↔ extension messages (shared types)
  extension/
    extension.ts        # activate: registers providers, commands and diagnostics
    workflowEditor.ts   # CustomTextEditorProvider for definition.xml
    workflowsEditor.ts  # CustomTextEditorProvider for workflows.xml
    layoutStore.ts      # modes A/B/C for node positions
    applyOperation.ts   # inputs, confirmations and WorkspaceEdit of an edit
    applyWorkflowsOperation.ts # the same, for workflows.xml
    createWorkflow.ts   # writing of a new definition.xml and its declaration
    definitionLocator.ts # search and opening of definition.xml files
    permissionClipboard.ts # clipboard shared between editors
    translationStore.ts # locales folders of open documents: reading and watching
    gitBaseline.ts      # version of the file at the last commit, and repository watching
    changeFeed.ts       # differences to send to a webview, when they change
    revealInXml.ts      # “Show in the XML”
    diagnostics.ts      # DiagnosticCollection, refresh and quick fixes
webview/                # React + @xyflow/react + elkjs, Vite bundle → dist/webview
  App.tsx, Graph.tsx, graphElements.tsx, layoutWithElk.ts, editing.ts, ContextMenu.tsx,
  panels/{Details,StatePanel,StatePermissions,CellPanel,TransitionPanel,WorkflowPanel,VariableFields,fields,common}.tsx,
  MatrixTab.tsx, Matrix.tsx, RoleGrid.tsx, OrphanList.tsx, InvalidBanner.tsx, Alert.tsx, problems.ts,
  AddPermissionRow.tsx, ChangeMark.tsx, clipboard.ts, marks.ts, showRoles.ts, vscodeApi.ts,
  ProblemsTab.tsx, GraphSearch.tsx, showInGraph.ts,
  WorkflowsApp.tsx, WorkflowBlock.tsx  # workflows.xml
test/
  fixtures/synthetic.xml         # constructs absent from the real files
  fixtures/real/                 # real files
  core/*.test.ts                 # vitest
  integration/                   # @vscode/test-electron (smoke tests)
```

## Milestones

### J0: project skeleton
- `package.json`: `engines.vscode`, scripts `build` (esbuild for the extension, Vite for the webview), `test` (vitest) and `test:integration`.
- Dependencies: `typescript`, `esbuild`, `vite`, `@vitejs/plugin-react`, `react`, `@xyflow/react`, `elkjs`, `vitest`, `@vscode/test-electron`, `@types/vscode`.
- `customEditors` contribution:
  - `ploneWorkflow.definition`, selector `**/workflows/*/definition.xml`;
  - `ploneWorkflow.workflows`, selector `**/workflows.xml`.
  - Both with `priority: "option"`. An “Open in Workflow Editor” command appears in the title bar of the XML editor, and the reverse action in the webview.

### J1: lossless parser and model (main risk, to be done first)
- **`tokenizer.ts`**: opening, closing and self-closing tags, attributes (name, value, value range, quote type), text, comments, `<?xml?>`, DOCTYPE, CDATA. Each token keeps `[start, end)`. On error, `{offset, line, message}` is thrown.
- **`tree.ts`**: `Element { name, attrs, start, end, openTag: Range, closeTag: Range|null, selfClosing, lineIndent, children, textRanges }`. `lineIndent` contains the spaces at the start of the line of the opening tag. The real files do not have a single indentation step (content of `obsolete` shifted by one space, `<guard>` at +2 in `ticket_workflow`): `usualIndent` infers it per parent-child pair.
- **`dcworkflow.ts`**: builds a typed model that keeps a reference to the source `Element` of each entity:
  - Workflow: `workflow_id`, `title`, `description`, `state_variable`, `initial_state`, `manager_bypass`, managed permissions, variables;
  - State: id, title, exit-transitions, permission-maps (`acquired`, roles);
  - Transition: id, `new_state`, `title`, `trigger`, `before_script`/`after_script`, action, full guard;
  - `<worklist>`, `<script>` and any unknown element are kept as `raw` (read-only).
- **Editing primitives** (`primitives.ts`):
  - `setAttr` only replaces the value range, and adds the attribute before `>` if it does not exist;
  - `setText`;
  - `insertChild(parent, xml, position)` takes the most frequent indentation among siblings of the same name, or failing that that of the parent plus the usual step for this parent-child pair. Neighboring comments do not move;
  - `removeElement` removes whole lines, line break included, if the element is alone on its lines.
  - If an edit changes nothing, the primitive returns `[]`.
- **Tests**:
  - round trip: `parse(text)` then reconstruction from the tokens must give back the text byte for byte, on each file of `fixtures/**` (CRLF, BOM, lines containing only spaces in `<default>`, empty `<guard>` on two lines);
  - each primitive: the resulting diff only touches the expected lines.
- **`synthetic.xml` fixture**: `<worklist>`, `<script>`, unknown element, comments, CDATA, entities, apostrophes, multi-line tag and `<guard/>`. The CRLF and BOM variants are generated by the tests.

### J2: extension and read-only graph
- **`workflowEditor.ts`**:
  - `resolveCustomTextEditor` parses the document and sends `layout`, then `model` to the webview;
  - listens to `onDidChangeTextDocument` (with a 150 ms debounce) and sends the model back at each change;
  - if the XML is invalid, sends `{type:"parseError", line, message}`. The webview then keeps the last valid model and displays the “Invalid XML at line X” banner. A recreated webview receives this last model again.
- **`core/view/workflowView.ts`**: the webview receives a dedicated view, without the model's `source` fields, which would send the XML tree several times. `revealInXml` designates an entity by its key, not by offsets that could be stale.
- **Keys**: ids are not necessarily unique (`envclassone_workflow` has two `abandoned` states). The key is `id`, then `id#2`. A duplicated target or transition is read at its first occurrence.
- **Webview**:
  - nodes = states, with a badge for the initial state, laid out by ELK from top to bottom (clearly more readable than left to right on the real files);
  - arrows = (source state, transition) pairs, so a shared transition such as `abandon` produces several arrows;
  - a transition or `new_state` that cannot be found leads to a dashed **ghost node**;
  - an empty `new_state` gives a loop;
  - icon on the arrow when the guard contains an expression;
  - side list of the transitions that no arrow shows;
  - read-only panels.
- **`layoutStore.ts`**, setting `ploneWorkflow.layout.mode` = `workspaceState` (default) | `auto` | `file`:
  - `auto`: ELK at each opening;
  - `file`: `definition.layout.json` next to the XML, written at the first move with all the nodes. An unreadable file is never overwritten;
  - `workspaceState`: `context.workspaceState`, with the URI as key.
  - In the `file` and `workspaceState` modes, nodes without a position are placed by ELK.
- **Protocol** (`protocol.ts`):
  - from the webview to the extension: `ready`, `openAsXml`, `moveNodes`, `revealInXml`, `rendered` (for the tests);
  - from the extension to the webview: `init`, `model`, `parseError`, `layout`.
  - `op` was added in J3, `diagnostics` in J4, `copy` and `clipboard` in J5.
- **BOM and line endings**, checked with VS Code 1.147.0 and 1.100.0 (`test/integration/encoding.ts`):
  - in LF or CRLF, with or without BOM, an edit by the primitives followed by a save only changes the targeted value. `getText()` strips the BOM, which saving keeps;
  - **mixed line endings are made uniform** (observed with a majority of CRLF).

### J3: editing
- **`edit/operations.ts`**: `planOperation(document, workflow, operation)` is pure and returns targeted `TextEdit`s (`coalesce`), the node keys that change and the entity to select. `impact` gives the text of confirmations. The result is re-read before being returned. Compound operations (guard) are applied step by step, then reduced to one replacement (`diffEdit`) that never splits a `\r\n`.
- **Scope**: initial J3, plus changing `new_state` and descriptions, deleting a `<transition>` and editing existing `<variable>` elements (their creation and deletion came after J6: see “Variables”).
  - Properties: only the modified fields are sent. A missing attribute is `""` and an equivalent boolean is not rewritten.
  - Description: updated where it is written (attribute or element), otherwise a `<description>` is created.
  - Guard: only the modified, added or removed values move. Order: permission, role, group, expression.
  - `<default>`: whitespace lines are kept. Unknown content stays read-only and a comment is never erased.
- **States**:
  - a created state is empty, after the last `<state>`;
  - a copy goes there too, comments included. Its `title` follows the new id if it was equal to the old one;
  - deletion removes only the `<state>`, after confirmation if some `new_state` target it or if it is initial.
- **Arrows**: deleting one removes the `<exit-transition>`. Drawing one from A to B (or A to A) offers the transitions that lead to B, or to create one; if there are none, only the id is asked. A created transition follows the model of the exports (`trigger="USER"`, action in the `workflow` category, empty guard).
- **Renaming**: all references change in a single undo, including the `<match>` elements of worklists on the state variable. The `title` does not change. Expressions, URLs, scripts and `.py` files remain out of scope.
- **Duplicates**: an operation targets the element designated by its key; references designate the first occurrence. Only that one takes its references along (renaming). When deleting a transition that has a namesake, the `<exit-transition>` elements are kept. Linking to a duplicated state that is not the first one is refused.
- **Extension** (`applyOperation.ts`):
  - inputs and confirmations are native (injected in the tests);
  - then a single `WorkspaceEdit` is computed on the current text. **Never any save**;
  - the edits of an editor go one at a time;
  - invalid XML or a disappeared target give a message, without modification.
- **Mixed line endings**: VS Code makes them uniform as soon as the file is opened. Decision: compare with the bytes of the file and **warn once** per document and per session, before the first edit.
- **Positions**: when a state is renamed, the position is copied to the new key and the old one is kept for undo. A new state is placed at the right click, a copy in a free spot next to the source. An edit never creates `definition.layout.json`.
- **Webview**:
  - panels as forms (`panels/fields.tsx`): commit on leaving the field, with Enter (Ctrl+Enter on multiple lines) or Ctrl+S; Escape cancels;
  - right-click menus (`ContextMenu.tsx`) on a state, an arrow and the background;
  - handle when hovering a state; the Delete key remains disabled;
  - on invalid XML, everything is disabled.
- **Protocol**: `op`, then `nodePositions` (before the model) and `select` (after).
- Copying and pasting permissions joined the state menu in J5.
- **Known limitations**:
  - after renaming the first of two namesake states, the second one changes key. If undone, the two nodes may overlap;
  - a `<guard/>` or a state written on one line is expanded at the first addition and does not close up afterwards.

### J4: validation
- **`validate/rules.ts`**: `validate(document, workflow, settings)` is pure. Each problem has an id, a severity, a message, the range to underline, the entity concerned (`ref`, and `edgeKey` if a single arrow is at fault) and sometimes a fix (`fix`):
  - `unknown-transition` (error): an `<exit-transition>` references a missing transition;
  - `unknown-state` (error): `new_state` or `initial_state` designates a missing state. An empty `new_state` is valid, an empty `initial_state` is not;
  - `undeclared-permission` (error): a map applies to an undeclared permission;
  - `missing-permission-map` (warning): a managed permission has no map in a state;
  - `isolated-state` (warning): no `<exit-transition>`, and no arrow from another state leads there. Ignored if there is only one state;
  - `orphan-transition` (warning): transition used by no state;
  - `duplicate-role` (warning): same role twice in a map;
  - `duplicate-id` (error): two states or two transitions with the same id, reported from the second one. References designate the first one.
  - `duplicate-permission-map` (error): two maps of a state for the same permission, reported from the second one. A fix removes the map only if it repeats the first one (`acquired` and set of roles) and contains neither a comment nor an unmanaged element. Between two different maps, there is none: which one Plone applies has not been checked.
- **Missing maps**: a permission mapped in **no** state (`Manage portal` in codt and envclassone) gives a single warning, on its `<permission>` line. Otherwise, one warning per state concerned.
- **Permission suggestion**: the closest one (Levenshtein), if it is the only one at that distance and within at most 20% of the length of the written name. Beyond that, the fixtures give bad suggestions. If the state already has a map for it, there is no fix.
- Setting `ploneWorkflow.validation.rules`: `{ "<ruleId>": "error" | "warning" | "info" | "off" }`. An unknown value is ignored.
- **`extension/diagnostics.ts`**:
  - every open `definition.xml` from disk, with or without a graph (`activationEvents: onLanguage:xml`). Files never opened are not validated;
  - on invalid XML, a single error at the faulty line;
  - quick fixes (remove the duplicate role, correct the permission name), without saving or warning about mixed line endings: any keystroke in the text editor has the same effect.
- **Webview**: `diagnostics` message after each `model`, and alone when the setting changes. Alerts on nodes, arrows, orphan transitions and “Workflow”; the messages are in the tooltip and at the top of the panel. Problems do not restart the layout.

### J5: permissions and matrix view
- **Operations** (`edit/permissions.ts`):
  - `setPermissionMaps` gives cells their content (`null` removes the map): every paste;
  - `changePermissionMaps` is relative (roles added or removed, `acquired`) and computed on the current text: two quick clicks do not overwrite each other;
  - `addPermission` and `removePermission`, with or without the permission-maps;
  - everything is computed on the original document, without re-reading it between two cells. Insertions at the same place are grouped.
- **Writing**:
  - an identical cell (`acquired` and set of roles, ignoring order and duplicates) produces no diff;
  - kept roles do not move. An addition takes its place in a sorted list, otherwise goes at the end;
  - a new map follows that of the previous declared permission, otherwise precedes the next one;
  - without a map, DCWorkflow acquires the permission without any role: a map created by adding a role or a permission has `acquired="True"`;
  - no map is created for an undeclared permission (message), but the existing ones can be modified;
  - refusal: two maps for the targeted permission, or a comment that would be lost.
- **Copy-paste at three levels** (`view/permissions.ts`, pure):
  1. whole state: the target becomes identical, extra maps are removed. Between two workflows, the permissions the source does not manage are kept;
  2. one permission, pastable onto a multiple selection of states;
  3. one role: two actions, add it or remove it on the permissions where the source has it.
- The **clipboard** is kept by the extension (`permissionClipboard.ts`) and shared between open editors: you copy in one workflow and paste into another. Messages `copy` and `clipboard`.
- **Managed permissions**: on addition, a modal offers to create the missing maps; on deletion, to remove the maps (the `guard-permission` elements are kept and listed). A single `WorkspaceEdit`.
- **Multiple selection of states**: Ctrl/Cmd/Shift+click on nodes or matrix headers.
- **Matrix view** (tab of the webview; the graph stays mounted, hidden):
  - states as columns, permissions as rows (declared ones, then those only mapped);
  - a click on a cell opens the role editor **in the right panel**: the focus remains usable for selection and keyboard. The same editor is used in the panel of a state;
  - rectangular selection with the mouse or with Shift+arrows, Ctrl/Cmd+C and V between ranges of the same size or from one cell to N cells. Pasting a cell without a map removes the map;
  - cells and headers are marked from the diagnostics (`permission` added to `Problem`).
  - These shortcuts are a default proposal; the spec leaves this point open.
- **Role grid** of a single state (`RoleGrid.tsx`), in the same tab: an “All states” / “One state” selector (`MatrixTab.tsx`):
  - permissions as rows (those of the state), `acquired` then the roles as columns, one checkbox per intersection. A row without a map is hatched, with `acquired` checked;
  - the columns are the roles of the file, sorted, then those added with “+”, in the order they were added. A column stays displayed after its last use is removed, as long as the webview lives;
  - menu of a role header: copy it, check or uncheck it everywhere; of `acquired`: check or uncheck everywhere; of a permission: copy it, paste a copied permission here. Each action makes a single edit;
  - no rectangular selection;
  - it shows the last selected state and follows its renames. “Show permissions by role” opens it from the menu of a state, a matrix header or the panel of a state. The mode and the state are kept in the webview state.
- **“+” buttons**:
  - after the last row of both views (`AddPermissionRow.tsx`): add a permission, with the `addPermission` request;
  - after the last column of the role grid: a field opens a column for a role. The XML only changes at the first checked box. A role already displayed is only brought into view.
- On invalid XML, only copying and viewing remain possible.
- **Known limitation**: when a state has two maps for the same permission, the panels and the matrix only show the first one, with a warning in the role editor. The `duplicate-permission-map` rule reports it.

### J6: workflows.xml
- **A `portal_type` has only one workflow**, shared or not with other types (rule given by the user; the real file respects it: 32 types, 8 shared workflows). A first “type → workflow chain” table was abandoned for this reason.
- **`model/workflows.ts`**: the declared `<object>` elements, the first `<bindings>`, its `<default>` and the `<type type_id>` elements with their `<bound-workflow>`. It reads the file as it is, even if there are several. A root other than `<object>` is an error; unknown content stays as `raw`.
- Observed in the real files:
  - the `codt_uniquelicence_workflow` folder contains `workflow_id="buildlicence_workflow"`: the two names may differ, and `workflows.xml` uses that of the **folder**;
  - `activation_workflow` is bound to types without being declared in `workflows.xml`: a workflow may come from elsewhere;
  - `<default>` is optional, and the file contains `##code-section` comments.
- **Requirement: `git diff` only shows the requested changes.** Nothing is re-serialized, and **the grouping only exists on screen**: no element is sorted or moved in the file.
  - Changing the workflow of a type or of `<default>` only modifies the value of `workflow_id` (one line). Removing or putting back a workflow removes or adds a line.
  - **Round trip without diff**: removing or adding a `<bound-workflow>` changes the shape of a `<type>` (`/>` or ` />`, `<type/>`, one line). The editor remembers the text before and after (`Shapes`); on the reverse change, it starts again from the original text, if the `<type>` has not been retouched.
  - A new element takes the indentation of its neighbors, and the quotes and closing most frequent for its name. A declaration follows the last one, so it stays in its `##code-section`.
- **Editing** (`edit/workflowsOperations.ts`): `assignType`, `setDefault`, `addType`, `removeType`, `declareWorkflow`, `deleteWorkflow`. The changes carry the expected workflow: if the XML has changed, they are refused. A deletion never erases a comment placed inside the element. A `type_id` cannot be renamed.
  - A `<type>` or `<default>` with **other attributes** (`remove`, `default_chain`…) is locked, because their effect is not interpreted. A type with **several workflows** is fixed in the XML. Both can still be deleted.
  - As for `definition.xml`: native inputs and confirmations, a single `WorkspaceEdit`, never any save, warning about mixed line endings.
- **View** (`WorkflowsApp.tsx`): one block per workflow, declared or bound, in alphabetical order, even without a type; then “No workflow”. A separate block gathers the types with several workflows, if any.
  - A type is **dragged** from one block to another (native HTML; the list scrolls near the edges). “Change workflow…” does the same through a list, with the keyboard or when the filter hides the target.
  - Menu of a block: open, new type here, set or unset as default workflow, show the declaration.
  - Marks, for information and without VS Code diagnostics: “default”, “duplicate” (`type_id`), “undeclared”, “other profile” (definition elsewhere in the open folder), “not found”.
  - The filter and the scroll are kept when the webview is recreated.
- **New workflow** (`createWorkflow.ts`, `edit/newWorkflow.ts`): the id, then the template.
  - Skeleton in the format of the exports: `creation` state, `state_variable="review_state"`, the five standard variables, without permission or transition.
  - Or a copy of a found `definition.xml` (the editor text if it is not saved): only `workflow_id` changes, and `title` if it repeated it. The other files of the source folder (scripts) are not copied; a message lists them.
  - **`definition.xml` is written to disk** next to `workflows.xml`, without ever overwriting; the `<object>` declaration is added without saving. If this addition fails, what has just been created is removed. **Undo removes the declaration, not the file.**
- **Deleting a workflow** (`deleteWorkflow.ts`), from the menu of its block. Choices of the user:
  - **refused while a `<type>` or `<default>` uses it**, even among several workflows: they must be given another workflow first. The message names them;
  - the folder is **permanently deleted** (no trash) with everything in it, scripts included. The confirmation lists the files.
  - All the declarations of that name are removed without saving, then the folder. If the edit fails, no file is deleted. **Undo restores the declaration, not the files.**
  - Only the folder next to this `workflows.xml` is deleted, never one of another profile. Without a `definition.xml` there, or if another referenced id has the same folder name, only the declaration is removed.
  - Refused for a symbolic link, or while a document of the folder has unsaved changes. If the XML or the list of files changes during the confirmation, nothing is done.
  - The editors of the deleted files are closed, and the positions kept in the workspace are forgotten.
  - The Problems entries of the deleted definition are removed explicitly: VS Code may keep its document open for a while, and `fs.delete` fires no event (seen in an integration run: still there after 30 s).
- **Opening** (`definitionLocator.ts`): a click on a workflow looks for `workflows/<id>/definition.xml` (spaces → `_`) next to the file, otherwise with `workspace.findFiles` (choice if there are several), then opens it in the node editor. The search is kept until a `definition.xml` is created or deleted, or the webview is recreated.
- **Protocol**: `workflowsOp`, `openWorkflow` and `revealChain`; in return `workflowsModel`, then `definitions`, and `showWorkflow` after a creation. The page indicates its editor (`data-view-type`), and `main.tsx` chooses `App` or `WorkflowsApp` without waiting for `init`.
- **Known limitations**:
  - the view describes the XML as written. The Plone import code **could not be read**: it has not been checked that a `<type>` without a `<bound-workflow>` (“No workflow”) does not receive the default workflow, nor what a duplicate `type_id`, `remove` and `default_chain` do;
  - the memory of shapes lasts as long as the editor is open; afterwards, only undo is exact. Removing then recreating `<default>` does not restore an unusual position or shape;
  - VS Code settings that reformat on save (trailing whitespace, XML formatter) may modify other lines; `definition.xml` files contain whitespace lines;
  - outside the open folder, only the definition of the same profile is found;
  - `findFiles` follows `files.exclude`: a definition in an excluded folder is “not found”;
  - watching may miss the deletion of a whole folder.

### Paths between two states
- With **two** marked states (Ctrl/Cmd/Shift+click): “Paths A → B” button of the right panel, or menu of one of the two states. A is the first one chosen. “Swap” gives B → A; “Exit” or Escape leaves the mode. Pasting permissions onto the marked states does not change.
- A path is a sequence of states without repetition. The parallel arrows of a step are **grouped** (`t1 | t2`) and loops are ignored.
- Only the shape of the graph counts: **guards are not evaluated**. A displayed path is therefore not necessarily allowed to a given user.
- `core/view/paths.ts`: Yen's algorithm, which produces paths by increasing length. Beyond 250, only the shortest ones are listed; the arrows of **all** the shortest ones remain highlighted (two breadth-first traversals).
- The webview computes everything from `WorkflowView`: no new message. The mode is not kept when the webview is recreated.

### Bending arrows
- Dragging the capsule of an arrow (beyond 3 px) bends it; a click still selects it. It is purely visual: **the XML is never touched**, and it can be done even if it is invalid.
- What is stored is the **offset** from the place of the capsule on the unbent arrow: the bend follows the moves of the states. It also follows the renaming of a state or a transition (`Plan.edgeKeys`), but a state copy does not inherit it.
- Storage follows `ploneWorkflow.layout.mode`. The offsets are in the position table, under `bendKey(arrow key)`: same `moveNodes` message, same storage. In `definition.layout.json`, they form an `edges` section, absent without a bent arrow.
- “Straighten the arrow” (right click) stores a zero offset, which the file does not write.
- Path (`edgePath.ts`): the curve is cut at the capsule, then this point and its two neighboring control points are shifted. The arrow always goes through the capsule, without an angle or a jump at the start of the gesture.

### PO translations
- The msgid is the `title`, compared **as is** (no approximation, no fallback on the id). With an empty title, the id is looked up.
- Search for `locales/<language>/LC_MESSAGES/*.po` in the folder of the XML then in its parents, up to the workspace folder included (outside the workspace folder: 8 parents). Proximity wins; within one `locales`, `plone.po` then the domains in alphabetical order.
- Ignored: empty `msgstr`, `fuzzy`, `msgctxt`, plurals, obsolete entries. A malformed entry is skipped.
- `missing-translation` validation rule (`error` by default): one problem per state or transition not found in the displayed language, or a single one on the workflow if there is no `.po`. It is separate from `validate`, because the `.po` files load after the XML. Nothing is reported before that, nor on an untitled document or a `git:` version.
- Language: list in the header, stored in `workspaceState` and common to the editors; by default `fr`, then `fr_*`, then the first one. No chaining from `fr_BE` to `fr`.
- “Translations” switch (webview state, off by default): nodes, arrows and the path list show the translation, or the id if there is none. The matrix, the orphans and the drop-down lists keep the ids. The State and Transition panels always show the translation, its msgid and its file. **It is never written in the XML.**
- Messages `translations` (after each `model`, and at each change of the `.po` files or of the language) and `setLanguage`. The model is not sent again when a `.po` changes.
- The `.po` files are watched: `locales` in each parent searched, then the content of each `locales` found. Only saved content is read.
- **Known limitations**: the text of `<action>`, which the Plone menu may display, is not looked up; the translations of packages installed elsewhere or located above the open folder are not found; two entities with the same title have the same translation.

### Differences with the last commit
- In both editors, like the Git gutter: **blue** = modified, **green** = added, **red** = deleted, with a square `~`, `+` or `−` badge. The reference is **`HEAD`**: the marks remain after a save and disappear after a commit; staging changes nothing. File absent from `HEAD` or repository without commits: everything is added. Outside a repository, ignored file, git missing or disabled (`git.enabled`), XML invalid at the commit: no marks, without an on-screen message.
- **The meaning is compared, not the text** (`core/diff/`): neither formatting, nor comments, nor order (except that of the workflows of a same type). Elements are matched by id. Moving a node or an arrow is not a difference.
- **Renaming** a state or a transition: recognized if everything else is identical and there is no other candidate. A single “Renamed” element, and the updated references are not marked. Otherwise: a deletion and an addition.
- **Deleted** elements are shown at their place, without any action. They stay out of `WorkflowView`: paths, drop-down lists, validation, matrix selection and pastes do not see them. In the graph, their nodes are apart: neither stored, nor laid out by ELK, nor counted by `rendered`.
- A modified arrow (target or transition) only has a badge on its label: the blue stroke already designates the selection and the paths. Adding or removing an arrow does not mark the state.
- **Git** (`gitBaseline.ts`): the `git` command (`git.path` setting), and not the API of the Git extension, which may ignore a parent or nested repository (based on its default settings, not checked at runtime). `core.fsmonitor=false` and no `--filters`, so that a repository does not make anything run; the extension is disabled in an untrusted folder. `HEAD`, `index`, `logs/HEAD` and `packed-refs` are watched; the repository is also re-read when coming back to the window or to the tab.
- Messages `changes` and `workflowsChanges`, sent only when the differences change (none outside a repository). They are computed on the last valid model.
- **Known limitations**:
  - a `git diff` may exist without any mark (comments, attributes not read, order, duplicate roles);
  - with duplicate ids, removing the first one may attribute the differences to the wrong copy;
  - a state deleted then recreated identically under another name passes for a rename;
  - a moved and uncommitted file is all green; Git LFS and filters are not handled;
  - a deleted node without a stored position is placed near its former neighbors; if it arrives after the first framing, it may be off screen.

### Variables: creation and deletion
- Workflow panel: “+ Add a variable…” and, in each block, “Delete the variable”. No renaming.
- **Creation**: only the id is asked. It is refused if it is taken by another variable or equal to `state_variable`. The `<variable>` follows the last one, with `for_catalog="False"`, `for_status="True"`, `update_always="True"`, an empty description, `<default>` and `<guard>`. Its block is opened and brought on screen (`showVariable` message, after `select`).
- **Deletion**: always confirmed. The message lists the worklists with a `<match>` on the variable and points out the five standard variables. Only the `<variable>` is removed; expressions and scripts are not checked.
- A `<default>` containing only whitespace is no longer displayed as an unmanaged element.
- **Known limitations**: the import by Plone of an empty description and `<default>` has not been checked; changing `state_variable` is not checked against the existing variables.

### Problems table
- 3rd tab of the `definition.xml` editor, “Problems (n)”: **the open workflow only**. n counts all problems, warnings and infos included, ignoring the filters; a rule set to `off` stays absent.
- Columns: severity, rule (`ruleId`, as in the settings), element, permission, message, in XML order.
- Cumulative filters: search (message, rule, element, permission, ignoring case and accents), severity toggles (their count takes the two other filters into account) and rule. The chosen rule is still offered when it no longer has problems.
- “Group by”: none, severity (from the most to the least severe), rule, element or permission (by first appearance, “No permission” at the end). Groups can be collapsed; changing the grouping expands everything.
- A click on a row, or Enter on its element, selects the entity without leaving the tab: the right panel allows fixing it and showing the XML. The selection also applies in the graph and the matrix.
- Filters, grouping and collapsed groups are kept in the webview state.
- Below 1150 px, the severity shrinks to its symbol and the rule wraps. Below 920 px, the Permission column is hidden: each message names its permission, which a test checks on the fixtures.
- Neither the extension nor the protocol changed: everything comes from the `diagnostics` message. The logic is in `core/view/problemsTable.ts`.
- Not planned: sorting by column, quick fixes from the table, problems of other workflows. Centering the graph goes through “Show in the graph” (see “Search and centering”).

### Back to workflows.xml
- “← workflows.xml” button in the header of the `definition.xml` editor, available even on invalid XML. `openWorkflows` message.
- The target is the `workflows.xml` of the same profile (`../../../workflows.xml`). Failing that, `findFiles("**/workflows.xml")`, with a choice if there are several and a message if there are none.
- It opens in the node editor, with the filter cleared, on the block of the workflow, highlighted for 3 s (`showWorkflow` message, as after a creation). The workflow is designated by the **folder** of the definition (spaces ↔ `_`), not by its `workflow_id`. If it is referenced nowhere, a message says so.
- `WorkflowsEditorProvider.show`: a hidden webview is destroyed and receives nothing. The request waits for its next `ready`. An already visible editor stays in its column.
- **Known limitation**: from a profile without `workflows.xml`, outside the open folder, nothing is found.

### Rearranging the graph
- Button in the graph controls and background menu, even on invalid XML (the XML is not touched). Always confirmed: positions and bent arrows are lost, **with no undo**.
- `LayoutStore.reset` only acts on the current mode. In `file`, `definition.layout.json` is deleted, then recreated at the next move; an unreadable file is never deleted, and nothing is then laid out again. Positions left over from another mode are kept.
- Messages `resetLayout`, then `layout` with `reset: true`: the webview runs ELK again and reframes. As at the first opening, the new positions are only stored at the first move.

### Search and centering
- Field at the top left of the graph; Ctrl/Cmd+F leads there on the Graph tab. States then transitions, by id, `title` or loaded translation (even if not displayed), ignoring case and accents. First the ids starting with the text, then those containing it, then the others.
- Arrows, Enter or click choose. Escape clears the field then leaves it, without closing the paths.
- The result is selected and framed, at scale 1 at most: the state, or the states the transition links. A transition without arrows is only selected. Deleted elements and ghost nodes are not searched.
- “Show in the graph”, in the State and Transition panels, does the same from the matrix or the problems table.
- **`fitView` (@xyflow/react 13)**: a `padding` given as a number counts in pixels. Margins are therefore written as percentages.
- Not checked: Ctrl+F in a real VS Code (tried in Chromium).

### Matrix filter
- “Permissions” and “States” fields (id or title), ignoring case and accents; comma-separated terms add up. The corner cell counts “n of m”.
- The range, the keyboard, copy, paste and the cell panel use the same axes (`matrixAxes`, `rangeBetween`): **no hidden cell is modified**. Changing the filter clears the cell selection.
- Ctrl+C and Ctrl+V in a filter field remain those of the browser.
- Deleted rows and columns follow the same filter. The “+” row remains.
- “One state”: only the permission filter applies. The actions of a column then only target the displayed rows, and their label says so. “Copy role” always takes the whole state.
- The menus of a state header keep their scope: the whole state, and all marked states, even hidden ones (the label gives their number).
- **Known limitation**: an added permission, or a created or renamed state, that does not match the filter does not appear; only the “n of m” count shows it.

## Critical files
- `src/core/xml/tokenizer.ts` and `tree.ts`: the format preservation guarantee depends on them.
- `src/core/edit/primitives.ts`: indentation inference and removal by whole lines.
- `src/extension/workflowEditor.ts`: synchronization between text, model and webview, error state.

## Verification
- `npm test` (vitest):
  - byte-for-byte round trip on `test/fixtures/**`;
  - unit tests of the primitives and operations, each checking the exact diff;
  - validation rules on the real `article127_workflow`: the five problems of the spec are detected, as well as `invalidate_completion` (missing transition referenced by `complete`).
- Files added to `test/fixtures/real/` are automatically covered by the round trip and the sweep of the primitives.
- `npm run test:integration` (@vscode/test-electron): open a real workflow with the custom editor, apply an operation (rename a state), check the document text and that an undo restores the original.
- Manual (F5, Extension Development Host):
  - open a `definition.xml`, edit in the graph then check with `git diff` that only the targeted lines change;
  - modify the raw XML on the side to make it invalid: the banner appears, then disappears after the fix;
  - open then save without changing anything: no diff.
