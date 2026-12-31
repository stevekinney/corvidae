# Input

Single-line text input with support for labels, addons, validation states, and helper text.

On touch, the field is at least 44px tall. With an addon, tapping the top or bottom border over the text field focuses the input.

## Usage

```svelte
<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let name = $state('');
</script>

<Input id="field" bind:value={name} label="Full name" placeholder="Jane Smith" />
{#if name}
  <p style="margin-top: 0.5rem; color: var(--cinder-text-muted);">Hello, {name}!</p>
{/if}
```

## Filled appearance

`appearance="filled"` draws an inset fill inside the same 1px `--cinder-control-border` edge, a 12px radius and the 2px focus ring. The edge is what keeps the 3:1 boundary: the fill alone measures about 1.1:1 against its surface and would fail WCAG 1.4.11. Hover darkens the edge, focus lifts the fill to the control surface under the ring, an invalid field keeps its danger edge, and a disabled field drops to the disabled fill. A read-only value drops the fill and keeps its dashed edge, so an editable field and a read-only value stay apart. Under `data-density="comfortable"` a field with no `appearance` is filled and 48px tall; the default density stays outlined, and `appearance="outlined"` opts a field out. The same prop is on Select, Textarea and SearchField.

```svelte
<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let email = $state('');
</script>

<Input id="email" appearance="filled" bind:value={email} label="Email" />
```

## Units

`units` puts a unit menu inside the field, at its end, so a value and its unit read as one control. Picking a unit calls `onUnitChange` and leaves the value alone: converting it is yours. Include the unit in use even when it is not one of the usual ones, or the menu has nothing to select. The menu takes the trailing slot, so it replaces `trailing`. NumberInput takes the same props.

```svelte
<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let blur = $state('4');
  let unit = $state('px');
</script>

<Input
  id="blur"
  label="Blur"
  inputmode="decimal"
  bind:value={blur}
  units={[{ value: 'px' }, { value: 'rem' }]}
  bind:unit
/>
```

## Text size

`--cinder-input-font-size` sizes the text and placeholder, with the leading and trailing text and the unit menu on the same line. Set it on an ancestor: `Input` puts `class` and `style` on the native `<input>`, so a property set there reaches the input alone, not the text beside it. Unset, the field keeps its own sizes. On a touch screen the text is never smaller than 16px. The `code` variant follows the size; a `bare` field keeps its own.

The fields that draw an `Input` follow an ancestor's size too: `Autocomplete`, `NumberInput`, `DurationField`, `PhoneInput`, `TimeField`, `DateRangeField` and `ColorField`. The selects beside those inputs, such as a duration's unit, a phone number's country and a time zone, keep their text size; a phone number's country select is as tall as the number.

Above about 14.7px of text a medium field grows past 32px, so it is taller than a button or select beside it. A `ButtonGroup` that joins the field to a button stretches the button to match. A long leading or trailing text is cut at 40% of the field.

Use `rem` or `px`: `em` and `%` compound in the unit menu. An empty or invalid value does not fall back to the default: the field takes the page's text size and loses the 16px floor on a touch screen. `initial` resets it.

```css
.compose {
  --cinder-input-font-size: 0.875rem;
}
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"outlined"` \| `"filled"` | no | — | How the field is drawn. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary the fill alone would lose, with a 12px radius, a 48px height in the comfortable density and the 2px focus ring. Left unset, the field follows its density: `filled` under `data-density="comfortable"`, `outlined` otherwise. |
| `class` | `string` | no | — | Custom class merged with `.cinder-input`. |
| `description` | `string` | no | — | Helper text rendered below the input and associated via `aria-describedby`. |
| `disabled` | `boolean` | no | — | When true, disables the input, matching the native `disabled` attribute. |
| `error` | `string` | no | — | Error message rendered below the input; also sets `aria-invalid` on the input. |
| `groupClassName` | `string` | no | — | Additional class names applied to the grouped control frame when leading or trailing content is present. |
| `id` | `string` | yes | — | HTML `id` for the underlying input, used to associate the `<label>` and ARIA attributes. Required. |
| `label` | `string` | no | — | Visible label text rendered above the input and linked via `for`/`id`. |
| `labelVisible` | `boolean` | no | `true` | Whether the `label` is visibly rendered. Set `false` to visually hide it while keeping it programmatically associated. |
| `leadingInteractive` | `boolean` | no | — | When true, the leading adornment is interactive and included in the accessibility tree. Default `false`. |
| `optional` | `boolean` | no | — | Appends "Optional" to the visible label. Do not combine with `required`; required wins. |
| `quietBorder` | `boolean` | no | `false` | Uses Cinder's opt-in quiet resting boundary for an outlined control in a dense settings surface. It remains at least 3:1 against both adjacent surfaces; hover, focus, invalid, disabled, and high-contrast states keep their standard treatments. |
| `required` | `boolean` | no | — | Marks the input as required for form validation, matching the native `required` attribute. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px, `lg` 40px, the same heights as a Button of that size. Replaces the native character-width `size` attribute, which Cinder does not forward; set a width with CSS instead. |
| `trailingInteractive` | `boolean` | no | — | When true, the trailing adornment is interactive and included in the accessibility tree. Default `false`. |
| `type` | `"number"` \| `"date"` \| `"email"` \| `"password"` \| `"search"` \| `"tel"` \| `"text"` \| `"time"` \| `"url"` | no | — | Input type controlling the browser's built-in validation and keyboard. Default `"text"`. `"email"` also defaults `autocapitalize="none"`, `spellcheck={false}` and `autocomplete="email"`; pass your own attribute to replace one. |
| `unit` | `string` | no | — | The unit in use, by its `value`. Bindable. |
| `unitLabel` | `string` | no | — | Accessible name of the unit menu. Defaults to the label followed by "unit". |
| `variant` | `"default"` \| `"code"` \| `"bare"` | no | `"default"` | Visual style. `"code"` applies a shared monospace metric set (font-family, font-size, line-height, tab-size) for source-like values such as regular expressions, URIs, or identifiers. `"bare"` is an editable title: text that looks like a 600-weight title, with no border at rest, a hover tint, a focus ring over the control fill, and a width that follows its content. |
| `descriptionAction` | `(opaque)` | no | — | Rendered after the helper text inside the same paragraph, so it joins `aria-describedby`: a quiet link such as "Where do I get one?". Shown only with `description`. Not expressible in JSON Schema; see the component types for the signature. |
| `inputAttachment` | `(opaque)` | no | — | Attachment for native input access and lifecycle-scoped listeners. Not expressible in JSON Schema; see the component types for the signature. |
| `leading` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onUnitChange` | `(opaque)` | no | — | Called with the unit a person picks. The value is left as it is: converting it is yours. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Notify after the bindable value has been committed. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChangeRequest` | `(opaque)` | no | — | Intercept a proposed value before the bindable value is written. Return a replacement value to transform it. Not expressible in JSON Schema; see the component types for the signature. |
| `trailing` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `units` | `(opaque)` | no | — | Units the value can be written in. They become a menu inside the field, at its end, so a number and its unit read as one control. The menu takes the trailing slot, so it cannot be combined with `trailing`. A form submits the value alone, so send the unit yourself. Include the unit in use even when it is not one of the usual ones, or the menu has nothing to select. Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | yes | — | Bindable current text value of the input. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
