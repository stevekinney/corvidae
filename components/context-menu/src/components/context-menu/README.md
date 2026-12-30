# ContextMenu

Right-click and long-press menu positioned at the user's pointer while reusing dropdown menu parts.

## Usage

```svelte
<script lang="ts">
  import { ContextMenu } from '@lostgradient/cinder';
</script>

<ContextMenu>
  <ContextMenu.Trigger>
    <!-- The trigger wraps a visible, focusable region; it draws nothing of its own. -->
    <div role="button" tabindex="0" aria-label="Quarterly report, right-click for actions">
      <strong>Quarterly report.pdf</strong>
    </div>
  </ContextMenu.Trigger>

  <ContextMenu.Menu>
    <ContextMenu.Item onclick={() => {}}>Cut</ContextMenu.Item>
    <ContextMenu.Item onclick={() => {}}>Copy</ContextMenu.Item>
    <ContextMenu.Separator />
    <ContextMenu.Item variant="danger" onclick={() => {}}>Delete</ContextMenu.Item>
  </ContextMenu.Menu>
</ContextMenu>
```

## Guidance

### Use When

- Providing contextual actions for a canvas, list row, file, or selected item.
- Opening a menu from a pointer location instead of a visible dropdown trigger.

### Avoid When

- The menu should open from a button — use dropdown.
- Showing arbitrary rich content rather than menu actions — use popover.

## Unhydrated pages

On a page that is never hydrated, only what the trigger wraps is shown; the menu is not in the server HTML. It opens at the pointer on a right click or a long press, which needs a script. Its actions must also be available from a button, such as a `DropdownMenu`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `anchorPoint` | { x: `number`; y: `number` } | no | — | Explicit pointer coordinates at which to anchor the menu, overriding the position captured from the right-click or long-press event. |
| `class` | `string` | no | — | Additional class names merged with the component's root class. |
| `disabled` | `boolean` | no | — | When true, disables context-menu activation on right-click and long-press within the trigger region. Default `false`. |
| `longPressDelay` | `number` | no | — | Duration in milliseconds a touch pointer must be held before the menu opens on mobile. Default `500`. |
| `open` | `boolean` | no | — | Controls the open state of the context menu; bindable for controlled usage. |
| `children` | `(opaque)` | yes | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onOpenChange` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
