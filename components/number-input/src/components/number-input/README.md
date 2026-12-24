# NumberInput

Numeric text input with increment and decrement stepper controls.

## Usage

```svelte
<script lang="ts">
  import { NumberInput } from '@lostgradient/cinder';

  let quantity = $state<number | null>(1);

  function handleChange(value: number | null) {
    quantity = value;
  }
</script>

<NumberInput
  id="quantity"
  label="Quantity"
  value={quantity}
  min={1}
  max={99}
  onValueChange={handleChange}
/>
<p style="margin-top: 0.5rem; color: var(--cinder-text-muted);">
  Value: {quantity ?? 'empty'}
</p>
```

By default the number is reported when the field is left, when Enter is pressed, or by a stepper. Set `commitWhileTyping` to report each number as it is typed, for a field whose value writes through at once; text that is not a number yet (a lone `-`) is held until the field is left, leaving the field reports nothing for a number (it was reported as it was typed, so a value shown rounded is not changed by a visit), and an emptied field reports `null` without marking a required field invalid while it has focus.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `adornment` | `string` | no | — | Optional non-interactive text rendered before the stepper controls. |
| `appearance` | `"outlined"` \| `"filled"` | no | — | The shared Input frame treatment. `filled` opts into the inset control surface. |
| `class` | `string` | no | — |  |
| `commitWhileTyping` | `boolean` | no | `false` | Reports each number as it is typed, not only when the field is left or Enter is pressed. Text that is not a number yet (such as `-`) is not reported and does not mark the field invalid until the field is left. Leaving the field reports nothing for a number, because it was reported as it was typed, so a value shown rounded is not changed by a visit. |
| `description` | `string` | no | — |  |
| `disabled` | `boolean` | no | — |  |
| `error` | `string` | no | — |  |
| `id` | `string` | yes | — |  |
| `label` | `string` | no | — |  |
| `locale` | `string` | no | — |  |
| `max` | `number` | no | — |  |
| `min` | `number` | no | — |  |
| `name` | `string` | no | — |  |
| `quietBorder` | `boolean` | no | — | Uses the shared quiet resting boundary for an outlined settings control. |
| `required` | `boolean` | no | — |  |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px, `lg` 40px, the same heights as an Input of that size. |
| `step` | `number` | no | — |  |
| `unit` | `string` | no | — | The unit in use, by its `value`. |
| `unitLabel` | `string` | no | — | Accessible name of the unit menu. Defaults to the label followed by "unit". |
| `value` | `number` \| `null` | no | — |  |
| `format` | `(opaque)` | no | — | Locale-aware formatting options passed to `Intl.NumberFormat`. Not expressible in JSON Schema; see the component types for the signature. |
| `inputAttachment` | `(opaque)` | no | — | Attachment for native input access and lifecycle-scoped listeners. Not expressible in JSON Schema; see the component types for the signature. |
| `onUnitChange` | `(opaque)` | no | — | Called with the unit a person picks. The number is left as it is: converting it is yours. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `units` | `(opaque)` | no | — | Units the number can be counted in, as a menu inside the field at its end. The menu replaces the stepper buttons and the adornment, which would crowd it; the arrow keys still step the number. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
