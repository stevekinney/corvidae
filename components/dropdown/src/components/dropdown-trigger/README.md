# DropdownTrigger

Activates the associated dropdown menu on click or keyboard interaction.

## Usage

`DropdownTrigger` is a compose-only leaf of [`Dropdown`](../dropdown/README.md). The idiomatic API is `Dropdown.Trigger`, reached through the parent namespace — see the [dropdown README](../dropdown/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

In server HTML the trigger opens its menu with `popovertarget`, so it works [without a script](../dropdown/README.md#without-a-script). It carries no `aria-expanded` there, because the browser reports the state itself; a script adds it.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caretVisible` | `boolean` | no | `true` | Render the trailing disclosure caret. |
| `class` | `string` | no | — | Additional class names merged with the component's root class. |
| `iconOnly` | `boolean` | no | `false` | The trigger shows only an icon (its name in visually hidden text): it is drawn square, as tall as it is wide, at its size, so a "More actions" menu in a row of buttons is a square, never a pill. Pair it with `caretVisible={false}`. |
| `mutating` | `boolean` | no | `false` | Marks a menu of actions that change something. Inside a stale `<StaleRegion>` the trigger goes inert: it keeps focus and carries `aria-disabled`, the menu does not open, and the region's reason describes it. It returns by itself when the region stops being stale. |
| `size` | `"xs"` \| `"sm"` \| `"md"` \| `"lg"` | no | — | Draws the trigger at this Button size. Inside a ButtonGroup, without this, it takes the size of the Button beside it, or `md`. |
| `variant` | `"primary"` \| `"secondary"` \| `"soft"` \| `"danger"` \| `"soft-danger"` \| `"ghost"` \| `"ghost-danger"` \| `"ghost-accent"` \| `"link"` | no | — | Draws the trigger as a Button of this variant. Inside a ButtonGroup (a split button) the trigger is always drawn as a Button, and without this it takes the variant of the Button beside it, so the two halves are one control with one seam; with neither it is `soft`, Button's default. Outside a group, without this, the trigger keeps its own bordered face. |
| `children` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
