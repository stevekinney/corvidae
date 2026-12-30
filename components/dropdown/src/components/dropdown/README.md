# Dropdown

Composite dropdown root that coordinates the trigger, menu, and item subcomponents.

## Usage

`Dropdown` is a compound component. Import the parent and compose its leaves via the namespace API: `Dropdown.Trigger`, `Dropdown.Menu`, `Dropdown.Item`, `Dropdown.Label`, `Dropdown.Separator`, and `Dropdown.Group`.

The menu reads as a modern menu (COR-2681). A row is 32px on a fine pointer and 44px on a touch screen, and items and group labels share one 8px inset. Hover, keyboard focus and press are a neutral ink overlay that shows on the raised menu in both themes. Items draw no hairline between them: put a `Dropdown.Separator` where a menu needs a division. A radio or checkbox item keeps a check column only as wide as the mark, and the label of a group of them starts where their text starts, past a leading icon when the items carry one. An anchored menu lines its panel's edge up with the trigger's edge, and its item text sits at the 8px inset: it does not follow the trigger's label, which pads further in.

```svelte
<script lang="ts">
  import { Dropdown } from '@lostgradient/cinder';
</script>

<Dropdown id="dropdown-actions">
  <Dropdown.Trigger>Options</Dropdown.Trigger>
  <Dropdown.Menu>
    <Dropdown.Label id="dropdown-actions-document">Document</Dropdown.Label>
    <Dropdown.Item>Edit</Dropdown.Item>
    <Dropdown.Item>Duplicate</Dropdown.Item>
    <Dropdown.Separator />
    <Dropdown.Item variant="danger">Delete</Dropdown.Item>
  </Dropdown.Menu>
</Dropdown>
```

The leaves are also named exports of `@lostgradient/cinder`.

The trigger shrinks to fit its container. For a long trigger label, wrap the text in an element that truncates itself with `min-inline-size: 0`, `overflow: hidden`, `text-overflow: ellipsis` and `white-space: nowrap`.

`Dropdown` supports two mutually exclusive APIs: the compound `Dropdown.Trigger`/`Dropdown.Menu` composition shown above, and a legacy `trigger`/`open` snippet-prop API. Do not mix the two on the same instance.

## Without a script

On a page that is never hydrated, the compound form's menu is in the server HTML as a closed native popover that `Dropdown.Trigger` opens, by pointer, Enter or Space. Tab reaches every enabled item, and Escape or a press outside closes the menu. Where the browser has popovers but no CSS anchor positioning, the menu opens in the middle of the screen; without popovers it does not open. An item with only `onclick` does nothing until a script runs, so give an item that must work without one an `href`. A menu opened before hydration stays open, with focus where the person has it, and nothing in it moves when the script arrives.

A served menu is placed by the stylesheet. At the default `sheetBelow`, `'640px'`, a narrower viewport docks it at the bottom from the start. The stylesheet cannot read another width, so there the served menu opens at its button, and one that is open when the script arrives docks only after it closes; with `sheetBelow={false}` it never docks. Where it is not docked it may also flip to the far corner, and it is at most `50vh - 3rem` tall, so that one side of its button always holds it, and scrolls; a long served menu is shorter than a scripted one.

An item's `disabledReason` and a group's label start beside the item's text before the script has measured it where the icon leads the item, is the item's own `<svg>`, and is 16px wide, or states a `width` of `14` or `20`, as a Lucide icon does with `size`. An icon of another size, one that comes last, or one wrapped in a `<span>` is placed when the script measures it, and the text then moves.

The legacy `trigger` snippet still needs a script: a button of your own has nothing that opens the menu. One that starts with `open` is served open, and its links work; if focus is inside it when the script arrives, it stays as served until it closes. It is not a popover, so nothing closes it without a script and it never docks before one: on a phone it opens at its button, and docks when the script arrives.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with the component's root class. |
| `id` | `string` | no | — | HTML id applied to the dropdown root element. Auto-generated when omitted. |
| `open` | `boolean` | no | — | Controls the open state of the dropdown menu; bindable for controlled usage. |
| `placement` | `"top-start"` \| `"top-end"` \| `"bottom-start"` \| `"bottom-end"` | no | — | Preferred menu placement relative to the trigger. Default `bottom-start`. The rendered menu may still flip to stay within the viewport. |
| `sheetBelow` | `string` \| `false` | no | — | Viewport width below which the menu docks to the bottom edge as a sheet, with the bottom Drawer's geometry, instead of anchoring to its trigger. Keyboard, focus, and dismissal behave exactly as when anchored. A simple CSS length such as `'640px'`, or `false` to always anchor. Default `'640px'`. |
| `children` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the menu opens or closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `trigger` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

`id` is optional (auto-generated) only for the legacy `trigger`/`open` API. The compound `Dropdown.Trigger`/`Dropdown.Menu` API requires `id` explicitly.

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

- `Dropdown.Trigger` — the button that toggles the menu; see [`dropdown-trigger`](../dropdown-trigger/README.md).
- `Dropdown.Menu` — the menu surface; see [`dropdown-menu`](../dropdown-menu/README.md).
- `Dropdown.Item` — a menu item with optional `variant="danger"`; see [`dropdown-item`](../dropdown-item/README.md).
- `Dropdown.Label` — accessible section label inside the menu; see [`dropdown-label`](../dropdown-label/README.md).
- `Dropdown.Separator` — a visual divider; see [`dropdown-separator`](../dropdown-separator/README.md).
- `Dropdown.Group` — accessible grouping for related items inside the menu; see [`dropdown-group`](../dropdown-group/README.md).

<!-- generated:subcomponents:end -->
