# Plone workflow node editor (VS Code extension)

Nov 27, 2026 · @Julien Chandelle

Summary of the brainstorming session. Example file: `liege.urban/src/liege/urban/profiles/default/workflows/article127_workflow/definition.xml`.

## Concept in one sentence

A VS Code extension that displays a DCWorkflow `definition.xml` as an editable node graph, where each change only touches the relevant lines of the file.

## Jim's decisions

- **Form**: VS Code extension. **Audience**: developers.
- **Node-based visualization and editing**: one state = one node; adding a state = adding a node.
- **Coverage**: all the information in the file is visible and editable.
- **Export**: the formatting does not change; only the changes appear in the diff.
- **Node positions**: extension setting, to choose from:
  - A. automatic layout at each opening;
  - B. layout file next to the XML, without a versioning sub-setting;
  - C. VS Code local storage.
- **Creating a state**: duplicate an existing node or create an empty one.
- **Copy-paste of permissions between nodes**, at three levels:
  1. whole state (all the permission-maps);
  2. one permission, pastable onto several states at once;
  3. one role (add or remove a role everywhere the source has it).
- **Matrix view** states × permissions (roles in each cell), in addition to copy-paste.
- **Managed permissions** (`<permission>` list at the top of the file): when one is added or removed, the extension always offers to create or delete the matching permission-maps, and the developer confirms.
- **Built-in validation**: VS Code *Problems* tab, underlining in the XML, alert on the nodes.
- **Renaming** a state or a transition: all occurrences in the XML are updated. `.py` files are out of scope; they are the developer's responsibility.
- **workflows.xml**: the extension also handles this file (associations between content types and workflows); clicking a workflow opens it in the node editor.

## Proposed technical leads (by Claude, not yet validated)

- **VS Code `CustomTextEditorProvider` API** ([Microsoft docs](https://code.visualstudio.com/api/extension-guides/custom-editors)): the file text remains the only source of truth. Each action in the graph becomes a targeted `WorkspaceEdit`, which gives for free undo/redo, the “unsaved” indicator, the git diff and opening the raw XML side by side.
- **React + React Flow (xyflow) webview** for the graph; ELK or dagre for the automatic layout (mode A).
- **Lossless parser**: for each XML node, keep the start and end positions in the text, the indentation of its line and the closing form. No re-serialization: only textual patches.
- **Choice of parser**: compare `@xml-tools/parser` (SAP, tree with positions) with a homemade tokenizer; the shape of DCWorkflow is regular enough for a homemade tokenizer to be realistic.

## Interaction model

### Graph

- **Node = state.** Badge for the initial state. Right click: duplicate, set as initial state, copy/paste permissions (3 levels), delete.
- **Arrow = (source state, transition) pair.** In DCWorkflow, a transition has no origin: only its destination (`new_state`) is defined, and it is the states that reference it through `<exit-transition>`. A shared transition such as `abandon` therefore produces several arrows.
- **Deleting an arrow** removes the `<exit-transition>` from the source state; the `<transition>` is kept.
- **Drawing an arrow from A to B**: reuse a transition that already leads to B, or create a new one.
- **Orphan transitions** (without a source state, for example `propose_complete`): displayed in a side list.

### Panels

- **Transition**: `title`, `trigger` (USER/AUTOMATIC), `before_script`/`after_script`, `<action>` (url, category, icon), full guard (`guard-permission`, `guard-role`, `guard-group`, `guard-expression`). Icon on the arrow when the guard contains an expression.
- **State**: permission-maps (roles, `acquired`), exit transitions.
- **Workflow**: `workflow_id`, `title`, `description`, `state_variable`, `initial_state`, `manager_bypass`, list of managed permissions, `<variable>`. Unmanaged sections (`<worklist>`, `<script>`) must never be lost; at the very least, they are displayed read-only.

### Matrix view

States as columns, permissions as rows, roles in each cell. It is used to spot inconsistencies and to edit in bulk (rectangular selection, as in a spreadsheet).

## Format preservation constraints

Observed in `article127_workflow`:

- the `obsolete` state is indented by 4 spaces, the others by 3;
- the `<default>` blocks of variables contain lines with only spaces;
- empty elements take various forms (`<guard>` followed by `</guard>` on the next line, empty permission-map with `acquired="True"`).

Resulting rules:

- every insertion or paste takes the indentation of the target element or of its neighbors;
- pasting permissions identical to those of the target produces no diff;
- opening then saving without changing anything gives a byte-for-byte identical file.

## Validation rules

Problems found in the example file, to be covered first:

- **Missing transition**: `validate_report_2` is referenced as an exit of `report_written`, but no transition has this name.
- **Undeclared or misspelled permission**: `urban: Add CODT_CODT_Inquiry` in `abandoned` (the declared permission is `urban: Add CODT_Inquiry`, which therefore has no map in this state).
- **Isolated state**: `frozen_suspension` has no incoming or outgoing transition.
- **Orphan transition**: `propose_complete` is not used by any state.
- **Duplicate role**: `Reader` twice in `View` for `abandoned`.

Proposed general rules: `new_state` and `initial_state` point to existing states; each managed permission has a map in each state; no map applies to an undeclared permission.

## Identified weak points and countermeasures

- **Lossless parser**: main technical risk of the project. Countermeasure: round-trip acceptance test (open then save, compare byte by byte) on all the workflows of liege.urban and Products.urban.
- **Simultaneous editing of the graph and the raw XML**: if the XML becomes temporarily invalid, the graph keeps the last valid state, displays an “Invalid XML at line X” banner, then resynchronizes.
- **Renaming**: update of all references in the XML (`new_state`, `<exit-transition>`, `initial_state`) in a single undoable change.
- **Inconsistent managed permissions**: avoided by the systematic offer confirmed by the developer.

## Open questions

- **Matrix view**: details of bulk editing (rectangular selection, paste, shortcuts).
- **Parser**: `@xml-tools/parser` or homemade tokenizer.
- **Validation**: severity per rule (error or warning) and ability to disable some?

## Next steps (proposed)

1. Prototype the lossless parser and the round-trip test on the existing workflows.
2. Create the extension skeleton (`CustomTextEditorProvider`) with a read-only React Flow webview.
3. Add editing: properties of states and transitions, then creation, duplication and deletion of nodes and arrows.
4. Add permission copy-paste, the matrix view and validation.
