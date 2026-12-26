# Footer

Footer layout primitive for brand text, grouped links, and a legal row.

## Usage

```svelte
<script lang="ts">
  import { Footer } from '@lostgradient/cinder';

  const groups = [
    { id: 'product', title: 'Product', links: [{ id: 'docs', label: 'Docs', href: '/docs' }] },
  ];
</script>

<Footer brand="Acme" {groups} copyright="© 2026 Acme" />
```

A marketing footer adds four optional props. `logo` is a snippet drawn above the `brand` text in the brand column. `social` is a list of `{ id, label, href, icon }` links, where `icon` is a Svelte component such as an icon from `@lucide/svelte`; each is drawn as an icon-only link named by its `label`, at the inline end of the legal row. `aside` is a snippet for a `NewsletterSignup` or a short call to action: on a wide footer it is a third column at the inline end of the main region, and below the link groups on a narrow one.

`layout="centered"` is a simple footer instead of columns: the brand, if any, then one centred row of links, then the `aside`, the social icons and the copyright. The row is every link of every group in order, followed by the `legalLinks`; group titles are not drawn. With none of these props the footer renders exactly as before.

## Lines

A footer draws a line across its top and, when it has a main region, another above the legal row. `divided={false}` draws neither, in forced colors too. The footer's padding and the gap above the legal row keep its parts apart. Without the top line, the footer's surface sets it apart only from a page of another color. On a page of the same color, as in the default light theme, only space does, and the page supplies that space.

```svelte
<Footer brand="Acme" {groups} copyright="© 2026 Acme" divided={false} />
```

## Lining up with a page's column

The footer spans its parent. To line its contents up with a centered column, set `--cinder-footer-content-max-inline-size` to that column's width, and `--cinder-footer-padding-inline` to its side padding where that isn't `--cinder-space-4`. The footer's surface and top line still span the window. The line above the legal row spans the contents.

```svelte
<div style="--cinder-footer-content-max-inline-size: 72.5rem">
  <Footer brand="Acme" copyright="Acme, Inc." />
</div>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `brand` | `string` | no | — | Optional brand/title text rendered in the first column. |
| `class` | `string` | no | — | Additional classes merged on the root element. |
| `copyright` | `string` | no | — | Copyright text in the legal row. |
| `description` | `string` | no | — | Optional supporting copy rendered under brand. |
| `divided` | `boolean` | no | `true` | Draws a line across the footer's top and above its legal row. Set `false` for a footer with neither. Its surface then sets it apart only from a page of another color; on a page of the same color, as in the default light theme, only space does, and the page supplies that space. |
| `label` | `string` | no | — | Accessible label for the footer landmark. |
| `layout` | `"columns"` \| `"centered"` | no | `"columns"` | How the footer lays out its content: `columns` or `centered`. The `centered` layout draws one row of links: every link of every group, in order, followed by the legal links. Group titles are not drawn. |
| `aside` | `(opaque)` | no | — | Extra content such as a `NewsletterSignup` or a short call to action. In the `columns` layout it ends the main region: a column of its own once the footer is wide enough, and below the link groups on a narrow footer. In the `centered` layout it sits under the row of links. Not expressible in JSON Schema; see the component types for the signature. |
| `groups` | `(opaque)` | no | — | Link groups rendered as columns in the main area. Not expressible in JSON Schema; see the component types for the signature. |
| `legalLinks` | `(opaque)` | no | — | Additional links rendered in the legal row. Not expressible in JSON Schema; see the component types for the signature. |
| `logo` | `(opaque)` | no | — | A logo, such as an `Image` or an inline SVG, drawn above the `brand` text in the brand column. Not expressible in JSON Schema; see the component types for the signature. |
| `social` | `(opaque)` | no | — | Icon-only links to social profiles, drawn at the inline end of the legal row. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->
