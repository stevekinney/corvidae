# @lostgradient/editor

Svelte components and headless tools for Markdown editing, threaded review, and document diffs.

## Installation

```sh
bun add @lostgradient/editor @lostgradient/cinder svelte
```

Use Svelte 5 and a bundler that compiles Svelte components, such as Vite with `@sveltejs/vite-plugin-svelte`. Cinder is a peer dependency, so the editor uses the copy your application installs. Install the other compatible peer dependencies declared by the package; package managers that install peers automatically resolve these during installation.

## Usage

```svelte
<script lang="ts">
  import { MarkdownEditor } from '@lostgradient/editor';

  let source = $state('# Notes');
</script>

<MarkdownEditor id="post-body" value={source} onValueChange={(next) => (source = next)} />
```

`id` supplies the editor's accessibility identifiers. `value` holds Markdown, and `onValueChange` receives the edited Markdown.

The root entry loads the required Cinder and editor styles. The `svelte` and `browser` export conditions select JavaScript modules and authored Svelte components from `lib`; the default condition selects the server build in `dist`. TypeScript declarations accompany the exports.

## Components

- `MarkdownEditor` provides rich Markdown editing using Milkdown and ProseMirror.
- `ReviewEditor` combines editing, threaded comments, and document export.
- `DiffViewer` displays Markdown diffs with change navigation and revert controls.
- `DiffReview` provides a file list, reviewed state, diff surfaces, and comment creation.
- `DiffReviewComments` provides the comments panel for a diff review session.

Import components by name from `@lostgradient/editor`. Component subpaths, including `@lostgradient/editor/markdown-editor` and `@lostgradient/editor/diff-viewer`, are also available. Headless editing utilities are exported from `@lostgradient/editor/editor`.

For rendering Markdown without an editor or a Svelte dependency, use `@lostgradient/markdown`.
