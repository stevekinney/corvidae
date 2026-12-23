# CodeBlock

Renders preformatted source code with optional syntax highlighting and copy controls. A synchronous highlight is already in the server HTML. With an asynchronous highlighter the first paint is the escaped plain-code fallback, and when highlighting resolves, the block keeps the same layout metrics.

CodeBlock imports no highlighter of its own, so a consumer bundle carries only the grammars it chooses. A block highlights with its `highlighter` prop, else with the highlighter an ancestor publishes through `setCodeHighlighterContext`, and renders plain code with neither. Build a highlighter with `shikiHighlighter` over the grammars your application renders, or use `fullShikiHighlighter` for every grammar Shiki ships.

## Usage

```svelte
<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';
  const code = `function greet(name: string): string {
  return \`Hello, \${name}!\`;
}

const message = greet('world');`;
</script>

<CodeBlock {code} />
```

## Highlighting on the server

A `highlighter` that returns a string runs during server rendering, so a page that is never hydrated still shows highlighted code, with its line numbers and notes. A highlighter that returns a promise, such as `shikiHighlighter`, cannot finish inside a render: the server HTML holds plain code and the browser highlights it after mount. The server still calls it once, to find that out.

`highlightedHtml` takes HTML highlighted ahead of time, such as by Shiki at build time, and wins over `highlighter`. It is **trusted and not sanitized**: the string is inserted as it is, so pass only what your own highlighter produced.

```svelte
<CodeBlock {code} language="typescript" highlightedHtml={data.highlightedHtml} lineNumbers />
```

`surface="theme"` gives the whole block, label and copy button included, the highlighter's own background and text color, so a dark theme such as Night Owl stays dark on a light page. It reads the colors from the inline style of the highlighted `<pre>`; plain code keeps the default surface.

The copy button is in the server HTML too, and does nothing until the page hydrates.

## Line numbers and notes

`lineNumbers` numbers each line in a gutter on the left. The numbers are generated content: a selection copies the code without them, and they are kept out of the accessibility tree. A wrapped line (`wrap`) is numbered once, and the gutter is as wide as the last number.

`annotations` draws a note under a line, for a file problem or a warning: the line's row takes the tone's tint, its number turns to the tone's color, and the note sits directly beneath with a glyph.

```svelte
<CodeBlock
  {code}
  language="json"
  lineNumbers
  annotations={[{ line: 11, message: 'Missing comma at the end of this line.' }]}
/>
```

Plain code is split into lines by the block itself. Highlighted code is marked in its HTML, on the server and in the browser alike, which needs a highlighter that wraps each line in an element with the class `line`, as Shiki does; a highlighter that returns a single `<code>` element cannot be numbered, so the block shows the plain, numbered rendering instead.

## Scrolling and wrapping

A code block scrolls inside its own box, with a scrollbar that is always painted from the shared scrollbar tokens. `wrap` breaks a long line instead, and hangs the rows after the first by two characters so each line of code reads as one unit. A wrapping block breaks a line at whitespace, and a long URL or path at a slash, dot, colon, hyphen or closing quote (a `<wbr>` after each, which adds no character), never inside a word unless one part is wider than the line. A flag such as `--notify` never breaks after its dashes. The copied text is the code as written.

## Copy

`copyable` adds an icon-only copy button. With a visible language label, the label and the button share a row above the code. With no visible label, the button floats over the code's top inline-end corner and the block has no header row at all; `copyFloating` chooses either layout outright. The button is named "Copy code", or for the language ("Copy SQL code", an acronym in its canonical case); `copyLabel` names it for the page ("Copy the Claude Code command"). A floating button reserves a rail at the inline end: a block that scrolls stops its scrollport before the rail on every row, and a block that wraps reserves the rail beside its first row only, so every further row keeps the whole width.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-code-block`. |
| `code` | `string` | yes | — | The code to render. |
| `copyable` | `boolean` | no | — | When true, render an icon-only copy button above the code. The block has no header bar or frame. |
| `copyFloating` | `boolean` | no | — | Float the copy button (and the language label, when shown) over the top inline-end corner of the code instead of giving them a row above it. Unset, the copy button floats whenever no language label is visible, so a block with only Copy has no header row; with a visible language label it shares a row with it. Pass `true` or `false` to choose either way. |
| `copyLabel` | `string` | no | — | The accessible name of the copy button, also its tooltip. Defaults to "Copy code", or "Copy SQL code" when `language` is set, an acronym such as JSON or SQL in its canonical spelling. Say what is copied when the page has more than one block ("Copy the Claude Code command"). |
| `highlight` | `boolean` | no | — | Whether to highlight. Defaults to `true` whenever `language` is set and a highlighter resolves from the `highlighter` prop or from context. `highlight={false}` is an absolute off switch: it disables ALL highlighting — including an explicit `highlighter` prop and a context highlighter. The block renders the escaped plain `<pre><code>` fallback while keeping the `language` label. When highlighting is enabled, client-side colorization may appear after first paint, but the block keeps stable layout metrics. |
| `language` | `string` | no | — | Optional language label rendered above the code (there is no header bar); also selects the grammar for highlighting. |
| `languageLabelVisible` | `boolean` | no | — | Whether to render the language label above the code. Default `true`. Pass `false` to keep `language`-driven highlighting without the visible label; with `copyable` also unset, nothing renders above the code. |
| `lineNumbers` | `boolean` | no | `false` | Number each line of the code. The numbers are drawn in the left gutter, kept out of the copied text and out of the accessibility tree, and a wrapped line is numbered once. Defaults to `false`. |
| `scrollFadeVisible` | `boolean` | no | — | Adds the shared scroll-driven fade classes to the horizontal (inline) edges of the code viewport. Every block that overflows already ends in a cue at its end edge, whatever this is: the block reports (`data-cinder-overflows-inline-end`) that code runs past that edge, so no line is cut mid-glyph without a sign that it continues. Presentation-only. Defaults to `false`. |
| `streaming` | `boolean` | no | `false` | The code is still arriving, as in a streamed reply with an open fence. A caret follows the final character, `streamingLabel` shows where the copy button will be, the copy button is withheld, and the bottom edge is dashed. Highlighting waits until it is `false`. Defaults to `false`. |
| `streamingLabel` | `string` | no | `"Writing…"` | The status shown while `streaming`. Defaults to `'Writing…'`. |
| `wrap` | `boolean` | no | `false` | Wrap a line longer than the block instead of scrolling it sideways. Defaults to `false`, which keeps the block a fixed-width box that scrolls inside itself with a visible scrollbar. |
| `annotations` | `(opaque)` | no | — | Notes drawn under specific lines, such as the line a file problem points at. Works with highlighted and plain code alike. Pass a new array to change them. Not expressible in JSON Schema; see the component types for the signature. |
| `highlighter` | `(opaque)` | no | — | Highlighter for this instance. Receives `(code, language)` and returns an HTML string (sync or async). Takes precedence over a highlighter an ancestor published through `setCodeHighlighterContext`; with neither, the block renders unhighlighted. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-code-block-background`
- `--cinder-code-block-edge`
- `--cinder-code-block-font-size`
- `--cinder-code-block-height`
- `--cinder-code-block-line-height`
- `--cinder-code-block-number`
- `--cinder-code-block-padding`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
