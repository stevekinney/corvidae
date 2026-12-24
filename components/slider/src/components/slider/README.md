# Slider

Drag handle input for selecting a numeric value within a bounded range.

## Usage

```svelte
<script lang="ts">
  import { Slider } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem; max-width: 24rem;">
  <Slider label="Volume" value={40} disabled />
</div>
```

## Layout

Slider's root fills its container's inline size (`width: 100%`), and its outer border box always matches the space you give it — the header row spans that full width, and an equal-width sibling control lines up with the root's edges exactly.

The thumb, track fill, and tick marks do not: they travel along an interval inset by half the rendered thumb's width on each side, so a thumb centered at `min` or `max` still keeps its own border box inside the root — it never overhangs past the root's inline edges the way a naive `left: 0%`/`left: 100%` placement would. That inset is computed from the actual rendered `.cinder-slider__thumb` size (`--_cinder-slider-thumb-size`, `1.125rem` by default), so it scales with `font-size` instead of assuming a fixed pixel diameter.

Pointer interaction follows the same interval: clicking or dragging anywhere in the reserved endpoint margin — including at the track's physical edges — still resolves to `min` or `max`. You don't need to add your own padding or a click handler to reach the ends of the range.

## Positions and amounts

The filled part of the track reads as an amount, which suits a volume or a brightness. Set `rangeVisible={false}` when the value is a position, such as a station on a tuner or a point on a timeline, where a fill suggests a quantity that isn't there. The track, ticks, thumbs, input and announced values stay the same.

```svelte
<Slider
  label="Station"
  min={88}
  max={108}
  step={0.1}
  value={97.5}
  unit="MHz"
  rangeVisible={false}
/>
```

## Ticks

A `ticks` array marks values along the track. By default it also limits the slider to those values: dragging lands on the nearest one, arrow keys step between neighbors and Page keys jump at least `pageStep` to another. Set `snapToTicks={false}` to mark notable values on a slider that moves freely between them; pointer and keyboard input then follow `step`, `pageStep` and `fineStep`, as they do without ticks. Home and End reach `min` and `max` either way, and both thumbs of a range follow the same rule.

```svelte
<Slider label="Dial" min={0} max={50} step={0.5} ticks={[10, 26, 42]} snapToTicks={false} />
```

## Compact headers and formatted values

`headerVisible?: boolean` (default `true`) hides the header row's label span. The value span always keeps rendering — hiding the label never leaves an empty gap in its place, and it never changes a thumb's accessible name, which always comes from `label` regardless of what the header displays.

`displayValue` replaces only that value span's text: `(value: number) => string` in single mode, `(value: [number, number]) => string` in range mode (called once with the full tuple, not once per thumb). It's independent of `valueText`, which formats `aria-valuetext` for assistive technology — set both when the visible text and the announced text should differ, or just `displayValue` to restyle what's shown while keeping the default `aria-valuetext` behavior.

```svelte
<Slider label="Scale" min={0} max={12} value={7} displayValue={(v) => `${v} notes, C4–B4`} />
<Slider
  label="Octave range"
  mode="range"
  min={0}
  max={22}
  value={[0, 22]}
  displayValue={([low, high]) => `${low}–${high}`}
/>
```

**Composing with FormField.** Slider already has an automatic mechanism for this: rendered inside `<FormField>`, it detects the field's label via context and omits its own label span, letting `<FormField>` own the label through `aria-labelledby` instead (see [Accessible name](./slider.a11y.md#accessible-name)). `headerVisible` doesn't replace that mechanism — it composes with it. The label renders only when both are true: `headerVisible` is `true` (the default) _and_ the Slider isn't inside a `FormField`. Set `headerVisible={false}` for a compact standalone Slider; inside a `FormField` it's redundant (the label is already suppressed) but harmless, and the value span keeps rendering either way.

## Without script

Server HTML that is never hydrated still moves and submits. Each thumb's native step is `any`, and the script does the snapping, so that value may fall between steps or ticks, and two range thumbs may cross. With scripting off (`@media (scripting: none)`), an enabled slider draws a plain track and hides its value text, because nothing could redraw either; `aria-valuetext`, set with `valueText` or `unit`, stays as served.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Extra class names merged with `.cinder-slider`. |
| `disabled` | `boolean` | no | — | Disables interaction. |
| `fineStep` | `number` | no | — | Optional Shift+arrow increment for continuous input. Also enables incremental pointer dragging with tenfold slower movement while Shift is held. |
| `headerVisible` | `boolean` | no | — | Whether the header row renders the visible label span. Default `true`. Hides only the label — the visible value text always stays, with no layout gap left behind — and never affects the thumbs' accessible names, which come from `label` regardless. This composes with, rather than replaces, the automatic label suppression a Slider already performs inside `<FormField>` (the field owns the label there via `aria-labelledby`, so Slider's own label span is omitted independent of this prop). Setting `headerVisible={false}` inside a FormField is a no-op for the label — it's already hidden — but still governs the value span the same way it does standalone. |
| `label` | `string` | yes | — | Visible label / accessible name for the slider. Required. |
| `max` | `number` | no | — | Maximum value. Default `100`. |
| `min` | `number` | no | — | Minimum value. Default `0`. |
| `mode` | `"single"` \| `"range"` | no | — | Slider mode. `"single"` renders one thumb and emits a scalar value; `"range"` renders two thumbs and emits a `[low, high]` tuple. Default `"single"`. |
| `name` | `string` | no | — | Form field name. The thumb itself submits it; a range slider submits `name.min` and `name.max`. |
| `pageStep` | `number` | no | — | Step increment for Page Up/Down. Default `step * 10`. |
| `rangeVisible` | `boolean` | no | — | Whether the track is filled up to the thumb, or between the thumbs in range mode. Default `true`. Turn it off when the value is a position, such as a tuner or a timeline, where a fill suggests an amount that isn't there. |
| `snapToTicks` | `boolean` | no | — | Whether a `ticks` array limits input to its values. Default `true`. When `false` the array only draws marks, and input follows `step`, `pageStep` and `fineStep`. No effect without an array. |
| `step` | `number` | no | — | Step increment for arrow keys. Default `1`. Use 0 for continuous pointer input. |
| `ticks` | `false` \| `true` \| `number`[] | no | — | Optional tick marks. `true` renders one per `step`. An array marks those values and, unless `snapToTicks` is off, limits pointer and keyboard input to them. |
| `unit` | `string` | no | — | Optional unit displayed with the current value, such as `%` or `ms`. |
| `displayValue` | `(opaque)` | no | — | Formats the visible value text shown in the header. Replaces only the value display — the `valueText` ARIA formatter is untouched. Absent a formatter, the value renders with the current unit-based formatting. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueCancel` | `(opaque)` | no | — | Called with the starting value when a changed gesture is abandoned or returns to its start. Restore preview here. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onValueCommit` | `(opaque)` | no | — | Called once when a changed pointer or keyboard gesture completes. Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | no | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |
| `valueText` | `(opaque)` | no | — | Formats the numeric value for `aria-valuetext`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->

### Reversible gestures

`onValueChange` and `bind:value` preview each pointer movement or keyboard step. Use `onValueCommit` to save the final value once per changed gesture. `onValueCancel` receives the starting value so the consumer can restore its preview after Escape, pointer cancellation, lost capture, or teardown. Both callbacks receive a number in single mode and an ordered tuple in range mode. An untouched gesture produces neither callback. A gesture that previews a change and returns to its starting value calls `onValueCancel` once, so consumers can settle their preview without recording an edit.

Pointer completion belongs to the pointer that started the drag. Losing focus during a pointer gesture cancels its preview. Keyboard completion belongs to the initiating value key, or focus loss. Releasing Shift does not finish a gesture. See the reversible preview example for separate preview and saved values.
