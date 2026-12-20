# XyPad

Adjust two independently named numeric axes using a pad and accessible sliders.

## Usage

```svelte
<script lang="ts">
  import { XyPad } from '@lostgradient/cinder';
  let value = $state({ x: 0, y: 0 });
</script>

<XyPad
  label="Position"
  x={{ label: 'Horizontal', min: -1, max: 1, step: 0 }}
  y={{ label: 'Vertical', min: -1, max: 1, step: 0 }}
  bind:value
/>
```

## Gestures

`onValueChange` previews changes. `onValueCommit` settles a changed gesture once. `onValueCancel` receives the starting value when Escape, pointer cancellation, loss of capture, teardown, or pointer blur abandons a preview. Consumers restore preview state in that callback. A gesture returning to its initial value cancels. Keyboard blur commits. An unchanged gesture emits nothing.

`step={0}` enables continuous input. Arrows move one percent of the range, Shift+arrows one tenth of a percent; Page keys move ten arrow increments. Positive steps remain discrete, including fractional steps such as `1 / 110`. Home and End reach both bounds. Shift slows pointer motion tenfold.

Axis `min`, `max`, `step`, labels, page increments and formatters are independent. Values use native axis units, with the maximum vertical value at the top. The visible sliders provide keyboard and assistive technology alternatives to dragging.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — |  |
| `disabled` | `boolean` | no | — |  |
| `label` | `string` | yes | — |  |
| `onValueCancel` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onValueChange` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onValueCommit` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `value` | `(opaque)` | no | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |
| `x` | `(opaque)` | yes | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |
| `y` | `(opaque)` | yes | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->
