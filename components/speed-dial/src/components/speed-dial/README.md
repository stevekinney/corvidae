# SpeedDial

SpeedDial composes a `FloatingAction` trigger with a directional cluster of quick actions. Use it when one primary floating action needs a small set of related secondary actions.

## Usage

```svelte
<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';
</script>

<SpeedDial aria-label="Quick actions">
  {#snippet trigger()}+{/snippet}

  <SpeedDial.Action label="Create" onclick={() => {}}>
    {#snippet icon()}C{/snippet}
  </SpeedDial.Action>
</SpeedDial>
```

## When the actions do not fit

The actions go on the `direction` side where they fit, then on the opposite side; a `left` or `right` dial may also go below or above its trigger. Where no side holds them all, they go on the side that holds the most and are cut to the room there, never over the trigger, and the list scrolls: by the wheel or a swipe over an action, and as focus moves through them. A column scrolls up and down and a row sideways, so a mouse wheel moves a row only with Shift held. The space between actions does not scroll: a press or a wheel there belongs to the page. The end of the list with more past it fades, in forced colors too, and a list that fits is not faded. This is the dial once its script runs; the served one, below, is cut to half the screen's height and scrolls, with no fade: an action cut at its edge, or a scrollbar where the platform draws one, is what says there is more.

## Without a script

In server HTML the actions are in a closed native popover that the trigger opens with `popovertarget`, so a page that is never hydrated opens the dial, Tab reaches each action, and Escape or a press outside closes it. CSS anchor positioning puts them beside the trigger, on the `direction` side or, where that has no room, another one; a browser without anchor positioning puts them in the middle of the screen. A dial that starts `open` is served closed, and opens when the script arrives. Up to `40rem` wide, a `left` or `right` dial is a column below or above its trigger. The order of a served dial's actions does not change when it changes sides, so on the other side the first action is the farthest from the trigger.

An action that only calls a function (`onclick`) does nothing without a script. For something that has to work then, use a destination: a link, such as a `FloatingAction` with `href`, outside the dial. `SpeedDial.Action` takes no `href`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-label` | `string` | no | — | Accessible label for the root group and trigger button. |
| `class` | `string` | no | — | Custom class merged with `.cinder-speed-dial`. |
| `direction` | `"up"` \| `"down"` \| `"left"` \| `"right"` | no | `"up"` | Direction the actions fan out. |
| `hidden` | `boolean` | no | `false` | Applies the native hidden attribute and makes the whole control inert. |
| `open` | `boolean` | no | `false` | Bindable open state. Trigger, Escape, outside click, and action activation update it. |
| `children` | `(opaque)` | yes | — | `SpeedDial.Action` children. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the dial opens or closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `trigger` | `(opaque)` | yes | — | Trigger icon or content rendered inside the FloatingAction. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

- `SpeedDial.Action` - a quick-action button with a visible label; see [`speed-dial-action`](../speed-dial-action/README.md).

<!-- generated:subcomponents:end -->
