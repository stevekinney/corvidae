# TableOfContents

On-page heading navigation for long-form content and docs layouts.

## Usage

```svelte
<script lang="ts">
  import { TableOfContents } from '@lostgradient/cinder';
</script>

<TableOfContents target="#article-content" />
```

`target` also accepts a live `HTMLElement` reference in addition to the CSS-selector string shown above; the generated schema below documents the selector-only form since a live element reference isn't JSON-Schema-expressible.

## Prerendered pages

Pass `items` on a prerendered or server-rendered page. Its links are in the server HTML, so they work before, and without, hydration. `target` reads headings in the browser and renders nothing on the server.

## Collapsible

```svelte
<TableOfContents {items} collapsible open={false} />
```

`collapsible` puts the list inside a `<details>` element whose summary reads the `ariaLabel` text, so a long list does not push the article off a phone screen. `open` is bindable and `true` by default. The list stays open after a link is followed. The disclosure works without hydration.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `ariaLabel` | `string` | no | `"On this page"` | Accessible name for the nav landmark. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-table-of-contents`. |
| `collapsible` | `boolean` | no | `false` | Puts the list inside a `<details>` disclosure whose summary reads the `ariaLabel` text. |
| `headingSelector` | `string` | no | `"h2, h3, h4"` | CSS selector used to gather headings inside the target element. |
| `observeRootMargin` | `string` | no | `"0% 0% -70% 0%"` | Root margin passed to IntersectionObserver for active-section detection. |
| `open` | `boolean` | no | `true` | Whether the collapsible list is shown. Ignored unless `collapsible`. |
| `target` | `string` | no | — | Schema surface accepts the CSS-selector form only; the component prop additionally accepts a live HTMLElement — see TableOfContentsProps.target. |
| `items` | `(opaque)` | no | — | Explicit nested TOC items for controlled mode. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called when the person opens or closes the collapsible list, with the new value. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-table-of-contents-link-active-color`
- `--cinder-table-of-contents-link-color`
- `--cinder-table-of-contents-link-indent-step`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
