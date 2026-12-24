# Textarea

Multi-line text input for longer freeform content with optional resize control.

## Usage

```svelte
<script lang="ts">
  import { Textarea } from '@lostgradient/cinder';
</script>

<Textarea id="notes" label="Notes" />
```

## Filled appearance

`appearance="filled"` draws an inset fill inside the same 1px `--cinder-control-border` edge, a 12px radius and the 2px focus ring, as on Input. Under `data-density="comfortable"` a textarea with no `appearance` is filled; the default density stays outlined, and `appearance="outlined"` opts a field out.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"outlined"` \| `"filled"` | no | — | How the field is drawn. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary the fill alone would lose, with a 12px radius and the 2px focus ring. Left unset, the field follows its density: `filled` under `data-density="comfortable"`, `outlined` otherwise. |
| `class` | `string` | no | — | Extra class names merged with `.cinder-textarea`. |
| `countVisible` | `boolean` | no | — | When `true` AND `maxlength` is set, renders a live character counter (`{value.length}/{maxlength}`) below the textarea. The counter element is wired into `aria-describedby` so screen readers announce it as part of the field's description, and it is also placed inside an `aria-live="polite"` region so updates are announced as the user types. |
| `description` | `string` | no | — | Helper text displayed below the textarea; wired via `aria-describedby`. |
| `disabled` | `boolean` | no | — | Disables the textarea. |
| `error` | `string` | no | — | Validation error message; sets `aria-invalid="true"` and `aria-describedby`. |
| `id` | `string` | yes | — | Unique identifier — required for label association and ARIA wiring. |
| `label` | `string` | no | — | Visible label rendered in a `<label>` element associated via `for`. |
| `maxlength` | `number` | no | — | Maximum character count. Passed through to the native `maxlength` attribute and shown as the limit in the `countVisible` counter. |
| `optional` | `boolean` | no | — | Appends "Optional" to the visible label. Do not combine with `required`; required wins. |
| `required` | `boolean` | no | — | Marks the field as required. Passed through to the native `required` attribute. |
| `rows` | `number` | no | — | Number of visible text rows. Defaults to 4. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Size step shared with the other fields. A textarea is taller than one line, so `size` sets only its block padding: `sm` 6px, `md` 8px, `lg` 10px, matching the inset of the fields beside it rather than their height. |
| `variant` | `"default"` \| `"code"` | no | `"default"` | Visual style. `"code"` applies a shared monospace metric set (font-family, font-size, line-height, tab-size) for source-like values such as raw JSON, YAML, or configuration text. |
| `onValueChange` | `(opaque)` | no | — | Called with the new text when a person edits it, before `oninput`. Not called when the parent sets `value` or a form resets. Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | no | — | Bound value of the textarea. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
