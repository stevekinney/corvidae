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
  {#snippet trigger(attributes)}
    <Button {...attributes} label="Open" onclick={() => (open = !open)} />
  {/snippet}

  <h2 id={headingId}>Panel heading</h2>
  <p>Panel content goes here.</p>
</Popover>
```

## The trigger's argument

The `trigger` snippet is given the attributes its button needs to open the panel before any script has run. Spread them on a `Button` or a `<button>`:

```svelte
<Popover bind:open label="Filters">
  {#snippet trigger(attributes)}
    <Button {...attributes} label="Filters" onclick={() => (open = !open)} />
  {/snippet}
  <p>Filter settings</p>
</Popover>
```

Until the popover mounts they hold `popovertarget`, which names the panel; it goes afterwards, so one press does not toggle twice. A `data-cinder-popover-opener` mark stays, so only that button is tinted while the panel is open. Keep your own `onclick`: it opens and closes the popover once the page has hydrated. A button that ignores the argument works once hydrated and does nothing before.

## What a page without a script shows

With a `trigger` snippet and without `lazy`, the panel and everything in it are in the server HTML as a closed native popover, and the button that spreads the argument opens it. Escape, the button and a press outside close it. It sits beside its button (in the middle of the screen in a browser without CSS anchor positioning), docked to the bottom edge below 640 pixels, where its title and Close button show. The arrow is not drawn, and a `sheetBelow` other than the default docks only once the page hydrates. A panel a person had open when the script arrives stays as it is until it closes, so Escape closes it even with `closeOnEscape={false}`, and a press on an `outsideClickIgnoreRefs` element closes it too. Below 640 pixels a `left` or `right` panel that is not docked goes below or above its button. Until a script places it, the panel sits by the button that opens it. In Chrome before 144 and Safari before 27 it sits by the trigger's first button instead, and replaces any `anchor-name` of your own on that button. A title too tall for its sheet, more than half of it, scrolls with the content once the page hydrates. Without a script, a sheet's title of more than two lines can cover a focused row, at 100% text as well as at 200%.

The fields of a closed panel belong to the form around them: they are submitted with it, and an empty `required` one makes it invalid. Pass `lazy` where they must not. A list that moves the row holding an open popover hides its panel; pass `lazy` for popovers in rows that move. With a nested pair both opened before the script ran, one Escape closes both, and it closes a `Modal` opened from such a panel.

Such a panel stays where you wrote it, before and after the page hydrates: it is not portaled, so `portalScopeClass` does not apply to it, it takes its styles from the elements around it, and it cannot sit in a `<p>`. It docks itself on a phone, whatever `focusManagement` says, where a `lazy` popover opens a `Drawer`. Its content is rendered while it is closed.

## `lazy`

`lazy` draws the panel only while it is open, as a popover without a `trigger` always does: nothing is in the server HTML, the panel is portaled once mounted, and below `sheetBelow` a popover that takes focus is a `Drawer`. Use it where the content is costly or must not exist while closed, or where the popover sits in a paragraph. A page that never hydrates cannot open it.

```svelte
<Popover lazy bind:open label="Details">
  {#snippet trigger()}
    <Button label="Details" onclick={() => (open = !open)} />
  {/snippet}
  <p>Drawn only while open.</p>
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

A panel beside its trigger is never taller than the room on its side, nor than its own `max-block-size` (28rem unless your `class` sets one), and scrolls when its content is. Where neither side has 192 pixels of room, a panel that took the focus covers some of its trigger; with `focusManagement="preserve"` it never does.

A Popover whose trigger is inside an open modal dialog, including a bottom sheet, stays anchored to that trigger at every viewport width. A panel in the server HTML docks where the text below says it opens a `Drawer`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `ariaLabelledby` | `string` | no | — | Id of an element labelling the panel. Wins over `label`. |
| `arrowVisible` | `boolean` | no | — | Render a directional arrow on the panel, except while its content has to scroll. Default `false`. |
| `class` | `string` | no | — | Extra class merged onto `.cinder-popover`. |
| `closeButtonVisible` | `boolean` | no | `true` | Whether the phone sheet draws its own X. The anchored panel never has one. Pass `false` when the content ends in its own way out, such as a Done button, so the sheet does not offer two. |
| `closeOnEscape` | `boolean` | no | — | Whether Escape closes the Popover. Default `true`. Set `false` when a parent composite widget (e.g. Combobox) owns Escape for the whole interaction, so the Popover does not shadow the parent's handler while its panel is open. |
| `focusManagement` | `"panel"` \| `"preserve"` | no | — | Focus behavior for each open session. Default `'panel'`. |
| `id` | `string` | no | — | Optional panel id. Defaults to a generated `cinder-popover-*` id. |
| `label` | `string` | no | — | Accessible name. Sets `aria-label` when `ariaLabelledby` is not supplied. |
| `lazy` | `boolean` | no | — | Draws the panel only while it is open: nothing in the server HTML, portaled once mounted, and a `Drawer` below `sheetBelow`. Without a `trigger` a popover always works this way. Default `false`. |
| `offset` | `number` | no | — | Distance in px between trigger and panel. Default `8`. |
| `open` | `boolean` | no | — | Open state. Bindable. Default `false`. |
| `placement` | `"top"` \| `"bottom"` \| `"left"` \| `"right"` \| `"top-start"` \| `"top-end"` \| `"bottom-start"` \| `"bottom-end"` \| `"right-start"` \| `"right-end"` \| `"left-start"` \| `"left-end"` | no | — | Anchor placement. Default `'bottom-start'`. |
| `portalScopeClass` | `string` | no | — | Extra class merged onto the portaled scope wrapper, which a served panel does not have. |
| `role` | `"dialog"` \| `"group"` \| `"listbox"` | no | — | ARIA role for the panel. Default `'dialog'`. |
| `sheetBelow` | `string` \| `false` | no | — | Viewport width below which the popover opens as a bottom sheet instead of a panel anchored to its trigger. With `focusManagement: 'panel'` the content renders in a modal `Drawer` at its bottom placement, which owns focus, Escape, and dismissal, and stays there until it closes; with `'preserve'` (focus stays on the trigger, as in Combobox) the panel itself docks to the bottom edge and keeps every other behavior. An open panel that is not in a `Drawer` docks when the viewport narrows past this width and goes back to its trigger when it widens. A simple CSS length such as `'640px'`, or `false` to always anchor. Default `'640px'`. |
| `titleVisible` | `boolean` | no | — | Whether the docked phone sheet shows `label` as a visible heading. The heading tells a person which control the sheet belongs to once it has left the trigger; it is never drawn on the anchored panel, which sits against its trigger. Pass `false` when the label is only an accessible name (a generic "Guidance", say) so the sheet does not gain a heading the anchored panel lacks. Default `true`. |
| `widthMode` | `"content"` \| `"match-anchor"` \| `"menu"` \| `"none"` | no | — | Floating panel width strategy. Default `'content'`. |
| `wireTriggerAria` | `boolean` | no | — | Whether Popover owns trigger ARIA wiring. Default `true`. |
| `children` | `(opaque)` | yes | — | Panel content. Required. Not expressible in JSON Schema; see the component types for the signature. |
| `initialFocus` | `(opaque)` | no | — | Optional callback for choosing the element that receives initial panel focus. Not expressible in JSON Schema; see the component types for the signature. |
| `onExitComplete` | `(opaque)` | no | — | Called once the panel's exit transition has genuinely finished and it has fully unmounted (see `_internal/OVERLAY-POLICY.md` § "Transition lifecycle"). Popover keeps its own panel mounted for the whole exit transition — driven by `data-cinder-closing`, not an `{#if}` gate around its own root — so a CONSUMER that composes Popover and wraps it in its own `{#if}` keyed directly on the same condition that flips `open` false would destroy the whole component instance before this exit ever gets a chance to play. Use this callback to decouple that wrapping condition from the live open state: keep the composing consumer's own mount gate true until this fires, then clear it. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the popover closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `outsideClickIgnoreRefs` | `(opaque)` | no | — | Additional elements treated as inside for outside dismissal. Not expressible in JSON Schema; see the component types for the signature. |
| `trigger` | `(opaque)` | no | — | Optional trigger snippet rendered inside a wrapper. Without `lazy`, the panel is in the server HTML and the button that spreads the snippet's argument opens it with no script. Not expressible in JSON Schema; see the component types for the signature. |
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
