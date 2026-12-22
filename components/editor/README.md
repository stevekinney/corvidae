# @lostgradient/editor

`@lostgradient/editor` is Cinder's [Svelte](https://svelte.dev/) Markdown editing, review, and diffing surface. It provides `MarkdownEditor` for [Milkdown](https://milkdown.dev/)- and [ProseMirror](https://prosemirror.net/)-based rich editing, `ReviewEditor` for threaded comments and export, `DiffViewer` for word-level Markdown diffs, and `DiffReview` and `DiffReviewComments` for aggregate diff review. Keeping that machinery here means an application that only renders buttons and tables does not install an editing runtime for moral support.

## Workspace usage

Declare `"@lostgradient/editor": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install --frozen-lockfile`. Within the workspace the package exports its TypeScript source from `@lostgradient/editor`; the consumer compiles it. Shared external versions come from the root Bun catalog.

The npm package resolves the `svelte` and `browser` conditions to its `lib` directory: the same modules with their TypeScript stripped to JavaScript, and the Svelte components as authored. A Svelte-aware bundler such as Vite with `@sveltejs/vite-plugin-svelte` compiles it with no `optimizeDeps` or `ssr.noExternal` configuration. Node resolves the `default` condition to a server build in `dist`.

Import components by name. The root entry loads the required Cinder and editor styles, and the consuming application compiles Svelte source:

```svelte
<script lang="ts">
  import { MarkdownEditor } from '@lostgradient/editor';
  let source = $state('# Notes');
</script>

<MarkdownEditor id="post-body" value={source} onValueChange={(next) => (source = next)} />
```

`id` is required because it supplies the component's accessibility identifiers.

## Components

- `MarkdownEditor` provides rich Markdown editing.
- `MarkdownField` is a labelled form field over `MarkdownEditor`: one rich-text surface whose value is Markdown, with a formatting toolbar the person can hide. It moved here from `@lostgradient/cinder` (COR-3170), because it needs the editor engine and the editor package depends on Cinder.
- `ReviewEditor` composes editing, threaded comments, front matter, and export.
- `DiffViewer` provides Markdown diffs, front matter, and revert controls.
- `DiffReview` provides aggregate single- and multi-target diff review: a file list with Reviewed checkboxes, the diff surface for the selected target, comment creation, a drafts inventory, and Markdown and JSON export.
- `DiffReviewComments` provides a resolution-aware comments panel for a `DiffReviewState` session, usable standalone or inside `DiffReview`.

All components, supported types, schemas, variables, and headless utilities are named exports from `@lostgradient/editor`.

### DiffViewer toolbar override

`DiffViewer`'s `toolbar` snippet prop is **total replacement**, not inversion of control: supplying it removes the entire built-in toolbar—the view-mode control, stat badges, copy and revert actions, and change navigation—with whatever the snippet renders instead. Unlike `@lostgradient/chat`'s `messagePart`/`row` overrides (see the "Overriding built-in rendering" section of [`@lostgradient/chat`'s README](../chat/README.md)), `toolbar` receives a read-only `DiffToolbarContext` (`hasChanges`, `hunks`, `stats`, `viewMode`) and no `renderDefault` snippet—there is no way back to the built-in toolbar from inside an override.

This is intentional, not an oversight: a caller embedding a standalone diff view outside a chat or review context may want a fully custom toolbar with no built-in chrome at all, which total replacement gives directly. Chat's built-in row and part rendering carries state (streaming, tool-call presentation, artifact resolution) that most overrides want to keep and only augment—`DiffViewer`'s toolbar does not carry equivalent state, so replacing it outright is a reasonable default rather than a gap.

One sharp edge worth knowing: `toolbarActions`—documented as the way to add a button to the toolbar _without_ replacing it—is only rendered from inside the _built-in_ toolbar. Supplying both `toolbar` and `toolbarActions` silently drops `toolbarActions`, since the override branch never renders it. If you need both custom chrome and the extra action, put the action's markup directly inside your `toolbar` snippet instead of relying on `toolbarActions`.

### MarkdownEditor reference schemes

`MarkdownEditor`'s `referenceSchemes` prop turns `[label](scheme:id)` links of the schemes the host configures into inline, atomic reference chips that are stored as the same Markdown link, byte for byte. Links with any other scheme, and every `http`, `https`, `mailto` and `tel` link, stay ordinary links. A chip steps, deletes, copies and pastes as one unit, and its accessible name is the label (or the kind and the label). The [component README](src/lib/components/markdown-editor/README.md#reference-schemes) has the rules.

### MarkdownEditor caret completion surface

The editor draws no completion popup. `onCaretContextChange`, `getCaretContext()`, `getCaretRect()`, `getEditableElement()`, `onBeforeKeyDown` and `replaceBeforeCaret()` give a host the text before the caret, the caret's viewport rectangle, the editing element, a first look at every key, and an undoable replacement of the typed text with plain text or a chip. The caret rectangle and the editing element are exactly Cinder `CommandMenu`'s caret source (`{ element, getCaretRect }`), so no adapter sits between them. The [component README](src/lib/components/markdown-editor/README.md#caret-completion-surface) has the contract, and the "Mention completion that inserts a reference chip" example is a working `@` completion.

## Breaking changes

### MarkdownEditor loads Milkdown lazily (COR-1322)

- **Import cost**: importing `MarkdownEditor` used to evaluate Milkdown and ProseMirror through the `editor/index.ts` barrel. The component now imports the Milkdown-free `editor/component-runtime.ts` surface, and Milkdown and ProseMirror load on the first rich-editor mount. Importing the package root still evaluates them, because the root re-exports the whole editor barrel.
- **`createEditorAttachment` timing**: it used to call `createEditor` synchronously when attached. It now loads the editor runtime with a dynamic `import()` first, so creation starts a few ticks later. An attachment detached before that load finishes no longer builds an editor at all; one detached after creation starts is still destroyed when creation resolves, as before.
- **No export moved off the barrel**: every name `editor/index.ts` exported is still exported from it, with the same signature. Inside the package, `getShortcutDisplay`, `getShortcutDefinitions` and `ShortcutDefinition` moved from `keymap-plugin.ts` to `keymap-shortcuts.ts`, and `templateCompletionPluginKey`, `computeCompletionState` and `detectTokenQuery` moved from `template-completion-state.ts` and `template-completion-query.ts` to `template-completion-transaction.ts`. Neither old path is a package export.

### MarkdownEditor template placeholders (COR-526)

- **Low-level props are reactive**: `placeholderCompletion` and `placeholderDecoration` used to be read once when the editor mounted. Replacing either object now updates the live editor without recreating it. They can no longer be combined with the new `placeholderDefinitions`; see the component README.
- **Popup rows**: rows used to show the path above one `types — description` line, and only the first eight matches existed. Rows now have separate path, types (`|`-joined, or `unknown`) and description elements. Every match is listed and scrolls, with eight visible rows. Matches sort by code-unit path order instead of `localeCompare`.
- **Keyboard and pointer**: arrow keys used to wrap around; they now stop at the first and last option. Tab used to accept the active option; it now dismisses without inserting and is not consumed, so the editor's own Tab binding runs next (which indents a list item or moves to the next table cell, and otherwise focus moves). A document change that Tab makes does not reopen the list. Escape used to be consumed whenever completion was tracking a token; it is now consumed only while the list is visible, and the dismissal lasts until the next edit. A `mousedown` on an option used to insert it; a click or tap now inserts it, while pointerdown only keeps the editor selection. A pointer or touch gesture that scrolls the list or is cancelled inserts nothing; a click with no preceding pointer gesture, such as one sent by assistive technology, inserts the option.
- **Undo after accepting**: accepting used to join the surrounding typing in one undo step. The acceptance is now its own undo step: typing immediately before or after it undoes separately.
- **Replacement range**: accepting inside a closed token used to replace everything up to the next `}}`. When the text between the caret and that `}}` is not a path (ignoring spaces and tabs), only the opener and the path characters after the caret are replaced, so prose such as `{{ to open and }}` survives.
- **No matches**: with no async lookup, completion used to close silently when nothing matched. It now stays hidden while the status region announces "No matching placeholders".
- **Token scanning**: completion and invalid-token decoration used to scan each block's whole text, across formatting and inline code. They now scan each run of identically formatted text, so tokens in inline code or code blocks are never decorated and a token can no longer cross a formatting boundary. `data-placeholder-validation-reason` can now be `blocked_path` as well as `malformed_token`, `invalid_path_format` and `unknown_placeholder`.
- **Editing element attributes**: the ProseMirror element now always has `aria-multiline="true"`. A caller's `aria-describedby` is merged with the placeholder instructions and diagnostics IDs instead of being written alone.
- **Editor API**: `EditorConfig.placeholderCompletion` and `EditorConfig.placeholderDecoration` are replaced by `EditorConfig.placeholders` (`{ definitions?, completion?, decoration?, valuesStatus? }`), with `placeholderListboxId`, `onPlaceholderStatusChange`, and `EditorState.setPlaceholderConfiguration()` for live replacement. `EditorAttachmentOptions.getPlaceholderCompletion` and `getPlaceholderDecoration` are replaced by `getPlaceholderConfiguration`. The placeholder plugins are installed on every editor and stay inert until configured. `createTemplateCompletionPlugin(getConfiguration)` is now `createTemplateCompletionPlugin({ listboxId?, onStatusChange? })`, and `createTemplateInvalidDecorationPlugin(getCandidates, getInvalidClassName?)` is now `createTemplateInvalidDecorationPlugin(initialConfiguration)`. Both read their configuration from `createTemplatePlaceholderConfigurationPlugin()`, which must be installed with them.
- **Styles**: the completion popup and invalid-token styles moved from the component's scoped styles into `prosemirror.css`, inside the `cinder.components` layer.

### MarkdownEditor modes and preview (COR-525)

- **`EditorMode` is wider**: it was `'wysiwyg' | 'source'` and is now `'wysiwyg' | 'source' | 'preview'`. Code that switches exhaustively over it, or assumes a non-rich mode is source, must handle `'preview'`.
- **Mode toggle placement**: with `modeToggleVisible`, the toggle used to render only inside the default toolbar row, so `toolbarEnabled={false}`, `readonly` and a custom `toolbar` snippet hid it. It now renders whenever `modeToggleVisible` is true: in the default toolbar row when that renders, and otherwise in its own row above the editing surface. It gained a third Preview option.
- **`onModeChange` timing**: switching between the rich editor and source used to call `onModeChange` before publishing the flushed rich-editor content through `onValueChange`. It now calls `onModeChange` after that content, so the callback sees the settled `value`.
- **`ToolbarContext`**: it adds `mode`, `canEdit` and `onModeChange(nextMode)`. Outside the rich editor its formatting fields are inactive: `editorContext` is `null`, `canUndo` and `canRedo` are `false`, no marks are active, the block is a paragraph, the link popover is closed and the handlers do nothing, even while a rich editor is retained behind preview.
- **Editing surface markup**: the rich editor element and the source textarea now sit inside a `.markdown-editor-surface` wrapper (`display: contents`), which is hidden and `inert` while preview shows.
- **Editor API**: `EditorState` adds `flushPendingChange()`, which takes a pending edit and cancels its debounced `onchange`, and `resetDocument(content)`, which replaces the document with an empty undo history and the caret at the end. Objects implementing `EditorState` must provide both. After either, a late report of the same document from Milkdown's listener no longer reaches `onchange`.

### MarkdownEditor source-mode history (COR-521)

- **Undo and redo in source mode**: the raw Markdown textarea used to rely on the browser's native textarea undo stack, which a value the component wrote itself (a completion acceptance, or a value change from the parent) could reset or skip. Source mode now keeps its own history from the moment the textarea mounts, whether or not placeholders are configured. Mod-Z undoes; Mod-Shift-Z, and Ctrl-Y on Windows, redo; the browser's Undo and Redo commands (`historyUndo` and `historyRedo` input events) replay the same history, and native undo never runs as well. Each ordinary input event is one step, with no time-based grouping; one complete IME composition is one step; one placeholder acceptance is one step. A new edit clears redo. An external `value` change or `setMarkdown()` clears the history and starts from the new text; placeholder configuration changes do not. Switching to the rich editor and back starts a fresh history, and readonly editors do not intercept the shortcuts. Each undo or redo updates `value` and calls `onValueChange` once.

## Package boundary

Editor owns its Milkdown and ProseMirror dependencies. Keeping it separate lets Cinder components stay independent of the editing runtime. The application uses the root catalog and lockfile to resolve shared versions.
