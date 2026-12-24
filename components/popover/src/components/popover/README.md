# Popover

Non-blocking floating panel anchored to a trigger element for contextual content.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { Popover } from '@lostgradient/cinder';

  let open = $state(false);
  const headingId = 'my-popover-title';
</script>

<Popover bind:open ariaLabelledby={headingId} arrowVisible focusManagement="preserve">
  {#snippet trigger()}
    <Button label="Open" onclick={() => (open = !open)} />
  {/snippet}

  <h2 id={headingId}>Panel heading</h2>
  <p>Panel content goes here.</p>
</Popover>
```

## Choosing this component

Use Popover for rich, interactive contextual content anchored to a trigger — help panels, color pickers, settings cards, and similar surfaces that do not need to interrupt the user.

| Situation | Reach for |
| --- | --- |
| Short descriptive hint shown on hover or focus | `Tooltip` |
| A list of navigable actions triggered from a button | `Dropdown` (sets `role="menu"`, manages arrow-key navigation) |
| A combo-box, tag picker, or filterable option list | `Combobox` (manages `listbox` role, keyboard selection, filtering) |
| Rich content, settings, or any non-menu panel | **Popover** |
| Focused task that should block the rest of the page | `Modal` or `Drawer` |

### `focusManagement` — `"panel"` vs `"preserve"`

- **`"panel"` (default):** Focus moves to the first focusable element inside the panel when it opens. Use this when the panel contains a form field or search input that needs immediate keyboard access (date pickers, filter panels, inline editors).
- **`"preserve"`:** Focus stays on the trigger after the panel opens. Use this for content-first panels (account settings, help text, status details) where the user is reading, not immediately interacting.

A Popover whose trigger is inside an open modal dialog, including a bottom sheet, stays anchored to that trigger at every viewport width.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `ariaLabelledby` | `string` | no | — | Id of an element labelling the panel. Wins over `label`. |
| `arrowVisible` | `boolean` | no | — | Render a directional arrow on the panel. Default `false`. |
| `class` | `string` | no | — | Extra class merged onto `.cinder-popover`. |
| `closeOnEscape` | `boolean` | no | — | Whether Escape closes the Popover. Default `true`. Set `false` when a parent composite widget (e.g. Combobox) owns Escape for the whole interaction, so the Popover does not shadow the parent's handler while its panel is open. |
| `focusManagement` | `"panel"` \| `"preserve"` | no | — | Focus behavior for each open session. Default `'panel'`. |
| `id` | `string` | no | — | Optional panel id. Defaults to a generated `cinder-popover-*` id. |
| `label` | `string` | no | — | Accessible name. Sets `aria-label` when `ariaLabelledby` is not supplied. |
| `offset` | `number` | no | — | Distance in px between trigger and panel. Default `8`. |
| `open` | `boolean` | no | — | Open state. Bindable. Default `false`. |
| `placement` | `"top"` \| `"bottom"` \| `"left"` \| `"right"` \| `"top-start"` \| `"top-end"` \| `"bottom-start"` \| `"bottom-end"` \| `"right-start"` \| `"right-end"` \| `"left-start"` \| `"left-end"` | no | — | Anchor placement. Default `'bottom-start'`. |
| `portalScopeClass` | `string` | no | — | Extra class merged onto the portaled scope wrapper. |
| `role` | `"dialog"` \| `"group"` \| `"listbox"` | no | — | ARIA role for the panel. Default `'dialog'`. |
| `sheetBelow` | `string` \| `false` | no | — | Viewport width below which the popover opens as a bottom sheet instead of a panel anchored to its trigger. The choice is made when the popover opens. With `focusManagement: 'panel'` the content renders in a modal `Drawer` at its bottom placement, which owns focus, Escape, and dismissal; with `'preserve'` (focus stays on the trigger, as in Combobox) the panel itself docks to the bottom edge and keeps every other behavior. A simple CSS length such as `'640px'`, or `false` to always anchor. Default `'640px'`. |
| `titleVisible` | `boolean` | no | — | Whether the docked phone sheet shows `label` as a visible heading. The heading tells a person which control the sheet belongs to once it has left the trigger; it is never drawn on the anchored panel, which sits against its trigger. Pass `false` when the label is only an accessible name (a generic "Guidance", say) so the sheet does not gain a heading the anchored panel lacks. Default `true`. |
| `widthMode` | `"content"` \| `"match-anchor"` \| `"menu"` \| `"none"` | no | — | Floating panel width strategy. Default `'content'`. |
| `wireTriggerAria` | `boolean` | no | — | Whether Popover owns trigger ARIA wiring. Default `true`. |
| `anchorRef` | `(opaque)` | no | — | Element the panel is placed against and takes its `match-anchor` width from, when that is not the trigger: a button inside a field can open a panel that lines up with the whole field. The trigger keeps its ARIA wiring and gets focus back. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | yes | — | Panel content. Required. Not expressible in JSON Schema; see the component types for the signature. |
| `initialFocus` | `(opaque)` | no | — | Optional callback for choosing the element that receives initial panel focus. Not expressible in JSON Schema; see the component types for the signature. |
| `onExitComplete` | `(opaque)` | no | — | Called once the panel's exit transition has genuinely finished and it has fully unmounted (see `_internal/OVERLAY-POLICY.md` § "Transition lifecycle"). Popover keeps its own panel mounted for the whole exit transition — driven by `data-cinder-closing`, not an `{#if}` gate around its own root — so a CONSUMER that composes Popover and wraps it in its own `{#if}` keyed directly on the same condition that flips `open` false would destroy the whole component instance before this exit ever gets a chance to play. Use this callback to decouple that wrapping condition from the live open state: keep the composing consumer's own mount gate true until this fires, then clear it. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the popover closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `outsideClickIgnoreRefs` | `(opaque)` | no | — | Additional elements treated as inside for outside dismissal. Not expressible in JSON Schema; see the component types for the signature. |
| `trigger` | `(opaque)` | no | — | Optional trigger snippet rendered inside a wrapper. Not expressible in JSON Schema; see the component types for the signature. |
| `triggerRef` | `(opaque)` | no | — | Explicit anchor element. Wins over the snippet-resolved focusable. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
