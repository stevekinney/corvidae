# Stack

One-dimensional layout primitive for arranging direct children with flexbox.

## Usage

```svelte
<script lang="ts">
  import { Stack } from '@lostgradient/cinder';
</script>

<Stack gap="var(--cinder-space-3)">
  <p>Primary content</p>
  <p>Supporting content</p>
</Stack>
```

## Props

`Stack` supports `direction`, `gap`, `rhythm`, `align`, `justify`, `wrap`, `as`, `class`, and `children`.

Use `rhythm="page"` for a column of page blocks. The stack puts `--cinder-space-6` before each block after the first. A Section or a wrapper with a Section as its first child takes its step from the stack at `--cinder-space-8`. Dialogs, popovers, and drawers are excluded from this spacing. Choose either `rhythm` or `gap`.

## Accessibility

Stack does not add roles, keyboard behavior, or ARIA state. Choose `as` only when the rendered element carries correct document semantics for the content.

The default `direction` is `column` and `wrap` is `false`. `Stack` only owns layout: use `gap`, `align`, and `justify` for flex placement, and choose `as="ul"`, `as="nav"`, or another element only when the children satisfy that element's semantics. It does not make interactive children accessible or recover from overflow; choose a responsive layout or an explicit scroll container when content can exceed the available width.
