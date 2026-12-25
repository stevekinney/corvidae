# @lostgradient/cinder

Accessible Svelte components, design tokens, styles, and machine-readable component metadata.

## Installation

```sh
bun add @lostgradient/cinder svelte
```

Use Svelte 5 and a bundler that compiles Svelte components, such as Vite with `@sveltejs/vite-plugin-svelte`.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
</script>

<Button id="save-project" variant="primary" label="Save changes" />
```

The root entry loads the base stylesheet and component styles. It establishes the cascade layers, tokens, and foundation rules. Component entrypoints also load their own styles; applications can import the base stylesheet explicitly from `@lostgradient/cinder/styles`.

Components expose accessible labels, keyboard behavior, and focus management through their props. Supply meaningful labels and unique identifiers wherever a component requires them.

## Package entrypoints

Import named components from `@lostgradient/cinder`, or use component subpaths such as `@lostgradient/cinder/button`. Compound components retain their namespace API, including `Tabs.List`, `Tabs.Trigger`, and `Tabs.Panel`.

The `svelte` and `browser` export conditions select JavaScript modules and Svelte components from `lib`. The default condition selects the server build in `dist`, and TypeScript declarations accompany the exports.

Component schemas, examples, and CSS variables are available through subpaths such as `@lostgradient/cinder/button/schema`, `@lostgradient/cinder/button/examples`, and `@lostgradient/cinder/button/variables`. The complete inventory is available from `@lostgradient/cinder/manifest`.

## Static HTML

For server-rendered HTML that never hydrates, `@lostgradient/cinder/enhance` exports `enhance(root)`. It adds copying to each `CodeBlock` rendered with `copyable` (as text and as an image) and to each visible `Table` under `root`, and returns a function that removes what it added. It needs no Svelte, loads each behavior only when the page has something for it, and works under `script-src 'self'; style-src 'self'`.

The page brings the stylesheets: `@lostgradient/cinder/styles/all`, or the styles of the components it uses together with those of `copy-button` and `@lostgradient/cinder/styles/utilities`, which hides the announcement text. A snapshot of the page's HTML needs the cleanup first: buttons cloned with the page do nothing, and `enhance` leaves them as they are. Do not run it on a page Svelte will hydrate; the buttons are already there, and adding to the markup first breaks the hydration.

Markdown editing and review components are available separately in `@lostgradient/editor`. Headless Markdown parsing and rendering are available in `@lostgradient/markdown`.
