# @lostgradient/markdown

A headless Markdown pipeline with CommonMark and GitHub Flavored Markdown parsing, deterministic serialization, HTML rendering, syntax highlighting, math, diffing, and placeholder templates. It has no Svelte dependency.

## Installation

```sh
bun add @lostgradient/markdown
```

## Parsing and serialization

```ts
import { parse, serialize } from '@lostgradient/markdown';

const result = parse('# Notes\n\n- [x] Write the introduction\n');
if (!result.success) throw result.error;
const markdown = serialize(result.ast);
```

The parser returns an mdast syntax tree. Serialization produces a deterministic Markdown representation of that tree.

Nesting is limited to 32 block quotes, list levels and footnote definitions around a line, and, counted separately, 32 `*` or `_` characters, 32 `~` runs and 32 `[` or `![` waiting to close. A marker past the limit is ordinary text, so deeply nested input stays cheap to parse and loses no words.

## Rendering HTML

```ts
import { renderMarkdown } from '@lostgradient/markdown';

const { html } = renderMarkdown('Hello, **world**!');
```

HTML rendering sanitizes output by default, and raw HTML is never rendered. The `rawHtml` option removes it (`'drop'`, the default), shows the words inside it as escaped text (`'words'`), or shows the markup itself as escaped text (`'source'`). Under `'source'`, HTML that stands on its own is in a paragraph with the class `cinder-raw-html`, which `white-space: pre-wrap` keeps in its lines.

## Package entrypoints

The package root exports the parsing, rendering, diffing, and template APIs. Focused entrypoints include `@lostgradient/markdown/pipeline`, `@lostgradient/markdown/rendering`, and `@lostgradient/markdown/diff`.

The npm package includes compiled JavaScript and TypeScript declarations. Use it from a server, a build script, or browser code that bundles the APIs it imports.
