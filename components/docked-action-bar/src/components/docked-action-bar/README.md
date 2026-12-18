# DockedActionBar

<!-- generated:a11y-record:required -->

`DockedActionBar` keeps a page's main actions at the bottom of its scrolling area, so they never scroll away: a live run's field with Send a message and Cancel run, or a review's Deny and Approve on a phone.

It is `position: sticky`, so it sits in the flow at the end of the content. The page scrolls behind it, and the content above it needs no bottom padding of its own because the bar occupies exactly that space. Put it inside the element that scrolls, as the last child. To dock it to the bottom of a short page as well, make its parent a flex column at least as tall as the scrolling area (`display: flex; flex-direction: column; min-block-size: 100%`): the bar's `margin-block-start: auto` pushes it down, and the parent's `gap` sets the space above it.

- **Variant**: `strip` (the default) is flush with its container and has only a top border, as the phone decision bar draws it. `card` is a bordered, rounded, raised card, as the run page draws it on a wide screen.

- **Safe area**: the bar's bottom padding is at least `env(safe-area-inset-bottom)`, so it clears the home indicator.
- **Keyboard**: while the bar is mounted, `--_cinder-keyboard-inset` carries how much of the screen the on-screen keyboard covers, and the bar rides above it. A bottom drawer and the toast region read the same property.
- **Touch**: the bar draws its controls at their own compact size on every pointer and at every width. Under a coarse pointer only a Button's hit area grows to 44px, through the Button's own pseudo-element, so its face stays compact.
- **Edge**: the bar's inline padding is 16px, a GroupedList row's text inset, so its words start on the same edge as the rows above it. Below 640px the flush strip adds no inset (the page's own gutter already holds it), so on a phone the words and buttons sit on the page's edges; set `--cinder-docked-action-bar-inline-inset` on the bar or an ancestor to choose another inset at any width.
- **Height**: while the bar is docked to the bottom of the viewport, or to the top of a bottom [`NavigationBar`](../../../../navigation-bar/src/components/navigation-bar/README.md), the distance to its top edge, safe area included, is the internal `--_cinder-docked-action-bar-height` on the document element (otherwise its own height is), and `ToastRegion` reads it to sit above the bar. The bar is sticky and in the flow, so the content above it never needs bottom padding of its own.
- **Off**: `off` and `reason` turn the actions off together. Buttons inside that opted in with `mutating` go inert exactly as under a `StaleRegion` (focusable, `aria-disabled`, described by the reason), and the reason is drawn under the row and announced politely. A field in the bar is the page's to make read-only, and the bar mutes an `Input` or `Textarea` inside it (the inset fill and muted text) while it is off.
- **A padded scrolling area**: the bar sticks to the bottom of what its scrolling area shows, inside that area's bottom padding, so a strip of the page shows under it as tall as the padding. A shell that wants room at the end of its scrolling area keeps it with a spacer after the content instead, and the bar sits flush at the bottom.
- **Narrow**: below 40rem of bar width the content stacks above the actions, which take their own row, each at its own compact width, ending at the trailing edge with the primary last; more actions than fit wrap onto further lines instead of overflowing.

## Usage

```svelte
<script lang="ts">
  import { Button, DockedActionBar, Input } from '@lostgradient/cinder';

  let connected = $state(true);
  let message = $state('');
</script>

<DockedActionBar
  label="Run actions"
  off={!connected}
  reason="Reconnecting… Send a message and Cancel run are off until the connection is back."
>
  <Input
    id="run-context"
    bind:value={message}
    label="Add context"
    labelVisible={false}
    placeholder="Add context the agent will see on its next step"
    readonly={!connected}
  />
  {#snippet actions()}
    <Button mutating variant="secondary">Send a message</Button>
    <Button mutating variant="secondary">Cancel run</Button>
  {/snippet}
</DockedActionBar>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-docked-action-bar`. |
| `label` | `string` | no | `"Actions"` | Accessible name of the bar, read as the name of its group: "Run actions", "Decision". |
| `off` | `boolean` | no | `false` | Turns the bar's actions off together, for one reason. Controls inside that opted in with `mutating` go inert (`aria-disabled`, still focusable, described by `reason`), exactly as under a `<StaleRegion>`, and the bar draws `reason` under its row. A field in the bar is the page's to make read-only; the bar mutes an `Input` or `Textarea` inside it while it is off. The bar keeps its place and its height, so nothing under it moves. |
| `reason` | `string` | no | — | Why the actions are off, drawn under the row and read as the description of every inert control: "Reconnecting… Send a message and Cancel run are off until the connection is back." It is announced politely when it appears. Ignored while the bar is not `off`. |
| `variant` | `"strip"` \| `"card"` | no | `"strip"` | How the bar is drawn: a flush strip with only a top border, or a bordered, raised card. The bar docks to the bottom of a short page when its parent is a flex column at least as tall as the scrolling area; the parent's `gap` sets the space above the bar. |
| `actions` | `(opaque)` | yes | — | The buttons, kept together at the end of the row. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | no | — | The leading part of the bar: a field, a consequence line. It takes the room the actions leave. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-docked-action-bar-shadow-color`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
