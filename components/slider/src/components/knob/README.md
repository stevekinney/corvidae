# Knob

Adjust one numeric value using a rotary dial.

## Usage

```svelte
<script lang="ts">
  import { Knob } from '@lostgradient/cinder';
  let value = $state(0.5);
</script>

<Knob label="Mix" min={0} max={1} step={0} bind:value />
```

## Icons

`icon` draws a picture above the dial, where the label sits. A row of audio-style controls can be told apart by it, with `labelVisible={false}`; with the label visible, the icon comes before the text. The icon is decorative and hidden from assistive technology, so `label` is still required and is still the accessible name. A disabled Knob's icon takes the disabled text color.

```svelte
<script lang="ts">
  import { Knob } from '@lostgradient/cinder';
  import Volume2 from '@lucide/svelte/icons/volume-2';
</script>

<Knob label="Volume" value={60} labelVisible={false}>
  {#snippet icon()}<Volume2 size={16} />{/snippet}
</Knob>
```

## Gestures

`onValueChange` previews changes. `onValueCommit` settles a changed gesture once. `onValueCancel` receives the starting value when Escape, pointer cancellation, loss of capture, teardown, or pointer blur abandons a preview. Consumers restore preview state in that callback. A gesture returning to its initial value cancels. Keyboard blur commits. An unchanged gesture emits nothing.

`step={0}` enables continuous input. Arrows move one percent of the range, Shift+arrows one tenth of a percent; Page keys move ten arrow increments. Positive steps remain discrete, including fractional steps such as `1 / 110`. Home and End reach both bounds. Shift slows pointer motion tenfold.

`labelVisible={false}` and `valueVisible={false}` visually hide those texts while preserving accessible naming and values. `onEdit` handles Enter and double-click; `onAssign` handles the context menu. Native focus and other div attributes are forwarded to the slider element.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional wrapper classes. |
| `disabled` | `boolean` | no | — | Disable all interaction. |
| `label` | `string` | yes | — | Accessible and visible name. |
| `labelVisible` | `boolean` | no | — | Whether the label is visible. Hidden labels remain accessible. |
| `max` | `number` | no | — | Maximum value. Default 100. |
| `min` | `number` | no | — | Minimum value. Default 0. |
| `pageStep` | `number` | no | — | Page key increment. Defaults to ten arrow increments. |
| `step` | `number` | no | — | Discrete step, or 0 for continuous input. Default 1. |
| `value` | `number` | no | — | Bindable numeric value. Defaults to the minimum. |
| `valueVisible` | `boolean` | no | — | Whether the current value is visible. Hidden values remain accessible. |
| `displayValue` | `(opaque)` | no | — | Visible value formatter. Not expressible in JSON Schema; see the component types for the signature. |
| `icon` | `(opaque)` | no | — | Icon drawn above the dial, before the label. Decorative: it is hidden from assistive technology, so `label` stays the name. With `labelVisible={false}` it stands in for the text. Not expressible in JSON Schema; see the component types for the signature. |
| `onAssign` | `(opaque)` | no | — | Request assignment through the context menu. Not expressible in JSON Schema; see the component types for the signature. |
| `onEdit` | `(opaque)` | no | — | Request precise editing with Enter or double-click. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueCancel` | `(opaque)` | no | — | Restore the initial value of an abandoned gesture. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Preview each changed value. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueCommit` | `(opaque)` | no | — | Settle a changed gesture once. Not expressible in JSON Schema; see the component types for the signature. |
| `valueText` | `(opaque)` | no | — | Accessible value formatter. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->
