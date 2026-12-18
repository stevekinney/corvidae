# Divider

A 1px visual rule for separating content regions. Horizontal by default; pass `orientation="vertical"` for toolbar group separators inside a flex container.

The canonical use case is **vertical dividers between toolbar groups**—for example, between action clusters in a `NavigationBar`. Because toolbars use horizontal flex layout, a vertical divider stretches to the row height automatically via `align-self: stretch`.

## Usage

```svelte
<script lang="ts">
  import { Divider } from '@lostgradient/cinder';
</script>

<!-- Horizontal rule between sections -->
<Divider />

<!-- Vertical rule between toolbar groups -->
<div style="display: flex; align-items: center; gap: 8px;">
  <button>Bold</button>
  <Divider orientation="vertical" />
  <button>Insert</button>
</div>
```

### With content

Pass `children` to draw a label or an action in the line. The line runs on both sides of the content by default; `labelAlign="start"` puts the content first, and `labelAlign="end"` puts it last. Children are ignored on a vertical divider.

```svelte
<script lang="ts">
  import { Button, Divider } from '@lostgradient/cinder';
</script>

<!-- A text label -->
<Divider>
  {#snippet children()}Today{/snippet}
</Divider>

<!-- A button in the line -->
<Divider>
  {#snippet children()}<Button variant="secondary" size="sm" label="Add" />{/snippet}
</Divider>

<!-- A start-aligned section label -->
<Divider labelAlign="start">
  {#snippet children()}Notifications{/snippet}
</Divider>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-divider`. |
| `decorative` | `boolean` | no | `true` | When `true` the element is hidden from assistive technology. |
| `inset` | `boolean` | no | `false` | Shortens the rule by `--cinder-space-2` on the perpendicular axis. |
| `labelAlign` | `"center"` \| `"start"` \| `"end"` | no | `"center"` | Where the content sits along the line. Only used with `children`. |
| `orientation` | `"horizontal"` \| `"vertical"` | no | `"horizontal"` | Layout axis the rule spans. |
| `tone` | `"subtle"` \| `"strong"` | no | `"subtle"` | Visual weight of the divider line. |
| `children` | `(opaque)` | no | — | Content drawn in the line, such as a text label or a Button. Horizontal only. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Accessibility

`decorative={true}` (the default) hides the element from assistive technology entirely with `aria-hidden="true"`. Use this for visual polish only.

`decorative={false}` exposes the element to screen readers. A horizontal divider renders as `<hr>`; a vertical divider renders as `<span role="separator" aria-orientation="vertical">`.

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
