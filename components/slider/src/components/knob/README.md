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

## Gestures

`onValueChange` previews changes. `onValueCommit` settles a changed gesture once. `onValueCancel` receives the starting value when Escape, pointer cancellation, loss of capture, teardown, or pointer blur abandons a preview. Consumers restore preview state in that callback. A gesture returning to its initial value cancels. Keyboard blur commits. An unchanged gesture emits nothing.

`step={0}` enables continuous input. Arrows move one percent of the range, Shift+arrows one tenth of a percent; Page keys move ten arrow increments. Positive steps remain discrete, including fractional steps such as `1 / 110`. Home and End reach both bounds. Shift slows pointer motion tenfold.

`labelVisible={false}` and `valueVisible={false}` visually hide those texts while preserving accessible naming and values. `onEdit` handles Enter and double-click; `onAssign` handles the context menu. Native focus and other div attributes are forwarded to the slider element.

## Props

<!-- generated:props:start -->
<!-- generated:props:end -->
