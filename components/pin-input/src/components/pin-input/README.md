# PinInput

Segmented one-time-code input: one native input with its character cells drawn behind it, and optional masking.

## Usage

```svelte
<script lang="ts">
  import { PinInput } from '@lostgradient/cinder';
  let code = $state('');
</script>

<PinInput id="otp" bind:value={code} label="Verification code" />
```

## Native forms

With `name`, a submitted form carries one `name` entry holding the whole code, mounted or not. A disabled field sends nothing. A code typed before hydration is kept. Unhydrated (server HTML that no script has hydrated) the input sends what was typed as it is: filtering to the `mode`'s character set, filtering a paste and marking the caret's cell need the script, so the server validates the code. With `required`, the browser refuses to submit a code shorter than `length`, with or without the script.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-label` | `string` | no | — | Group accessible name when no visible `label` is supplied. |
| `aria-labelledby` | `string` | no | — | Space-separated list of ids that label the group when no `label` is supplied. |
| `class` | `string` | no | — | Extra class names appended to the root group element. |
| `description` | `string` | no | — | Optional description text rendered below the cells. |
| `disabled` | `boolean` | no | — | Disable the input, so it submits nothing. |
| `error` | `string` | no | — | Optional error message; sets `aria-invalid="true"` on the group and the input. |
| `id` | `string` | yes | — | Stable id of the input. |
| `label` | `string` | no | — | Visible label rendered above the cells. |
| `labelVisible` | `boolean` | no | `true` | Whether the `label` is visibly rendered. Set `false` to visually hide it while keeping it programmatically associated. |
| `length` | `number` | no | — | Number of characters, and of cells. Normalized to an integer in `[1, 12]`; non-finite or out-of-range values fall back to `6`. |
| `masked` | `boolean` | no | — | Make the input a password field without changing the emitted value. |
| `mode` | `"numeric"` \| `"alphanumeric"` | no | — | Character set the code accepts. Defaults to `'numeric'`. |
| `name` | `string` | no | — | Form-control name of the input, which submits the code. |
| `required` | `boolean` | no | — | Mark the input as required. |
| `value` | `string` | no | — | Bindable code value. Defaults to an empty string. **No write-back normalization.** The bound prop reflects exactly what the consumer set — it is NOT mutated back to the filtered/length-capped value. The displayed and submitted value is normalized via `$derived`, but the binding itself is left untouched. This is intentional: the consumer owns the source of truth, and silent mutation of a bound prop is a surprising side-effect. |
| `autocomplete` | `(opaque)` | no | — | `autocomplete` value of the input. Defaults to `'one-time-code'` so iOS and Android can autofill SMS codes. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Fires only for user-initiated committed value changes (typing, paste, autofill, backspace). Never fires for external prop synchronization. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
