# Chip

Compact token for issue labels, free-form tags, applied filters, selected entities, and removable or toggleable choices.

Use `Chip mode="display"` for issue labels and short tags only. Use Badge for attached counts, statuses, and compact annotations. Label and value metadata for a record (an owner, a created date, a price) is not a row of chips: put it in a [`DescriptionList`](../../../../description-list/src/components/description-list/README.md), or a [`KeyFacts`](../../../../key-facts/src/components/key-facts/README.md) row for a few typed facts, so the labels line up and the values read as text.

## Usage

```svelte
<script lang="ts">
  import { Chip } from '@lostgradient/cinder';
</script>

<Chip label="frontend" mode="display" variant="info" />
```

## Filled, and a selection that reads louder

A display chip is filled with no edge. A resting toggle chip is outlined with no fill, whatever its `variant`, so it never reads as chosen. A selected toggle chip (`pressed`) takes a tint, a matching label and edge, and a check glyph before its label, so the selection is not carried by colour alone. The tint is the accent, or the status of its `variant`, and never a solid fill. A toggle chip is a control, so it is at least `--cinder-control-height-xs` tall and a coarse pointer lifts it to the 44px touch target; a display chip is a label and keeps its compact height.

## Suggested chips

`suggested` marks a chip the product drafted that is not saved until the person confirms it, such as a suggested context on a drafted next action. On a neutral chip the label reads in the accent text colour, and assistive technology hears "Suggested" before the label. A small sparkle glyph before the label gives a sighted person a cue that is not colour alone (WCAG 1.4.1), on every variant. The chip gains no tint, border or second pill; a status variant keeps its tone and the spoken word.

```svelte
<script lang="ts">
  import { Chip } from '@lostgradient/cinder';
</script>

<Chip label="@phone" suggested />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `brandColor` | `string` | no | — | Optional third-party brand color mixed toward the foreground for legibility. |
| `breakable` | `boolean` | no | — | Allow long entity URLs to wrap at any character. |
| `class` | `string` | no | — | Additional class names merged onto the chip element. |
| `density` | `"toolbar"` | no | — | When set to `"toolbar"`, opts the chip into compact toolbar sizing to align with sibling toolbar controls. |
| `disabled` | `boolean` | no | — | Toggle and removable modes. Turns off the toggle, or the remove button. |
| `label` | `string` | yes | — | Visible text content of the chip. |
| `mode` | `"display"` \| `"toggle"` \| `"removable"` | no | — | Rendering and interaction mode. Default `"display"`. |
| `pressed` | `boolean` | no | — | Toggle mode only. Whether the chip is currently in the pressed (selected) state. Reflected as `aria-pressed`. |
| `removeAriaLabel` | `string` | no | — | Removable mode only. Accessible label for the remove button. Defaults to `Remove` followed by the chip's `label`. |
| `size` | `"sm"` \| `"md"` | no | — | Size of the chip. Default `"md"`. |
| `suggested` | `boolean` | no | — | Marks the chip as a suggestion that is not saved until the person confirms it. On a neutral chip the label reads in the accent text colour, and assistive technology hears "Suggested" before it. A small sparkle glyph before the label tells a sighted person too, not colour alone. The chip gains no tint or border. |
| `variant` | `"neutral"` \| `"success"` \| `"warning"` \| `"danger"` \| `"info"` \| `"accent"` | no | — | Color variant applied to the chip. Default `"neutral"`. |
| `leadingIcon` | `(opaque)` | no | — | An icon drawn before the label. It is hidden from assistive technology. Not expressible in JSON Schema; see the component types for the signature. |
| `onPressedChange` | `(opaque)` | no | — | Toggle mode only. Called with the new state when the chip is pressed. Set `pressed` from it. Not expressible in JSON Schema; see the component types for the signature. |
| `onRemove` | `(opaque)` | no | — | Removable mode only. Called when the remove button is pressed. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
