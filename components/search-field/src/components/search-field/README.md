# SearchField

Dedicated text input with a clear button and search icon for filtering or querying.

## Usage

```svelte
<script lang="ts">
  import { SearchField } from '@lostgradient/cinder';
</script>

<SearchField />
```

## Filled appearance

`appearance` is forwarded to the inner Input: `"filled"` draws the inset fill inside the 1px `--cinder-control-border` edge, and a field with no `appearance` is filled under `data-density="comfortable"` and outlined otherwise.

## Icon size

Both icons, the magnifying glass and the clear glyph, are `1rem` at every `size`. A page that enlarges the field's text sets `--cinder-search-field-icon-size` on the field or any ancestor. The clear button is then at least 32px wide, so its 44px target never covers the text.

```css
.filters {
  --cinder-search-field-icon-size: 1.5rem;
}
```

## Text size

`--cinder-input-font-size`, on the field (its `class` is on the wrapper) or any ancestor, sizes the text and placeholder. Unset, the field keeps its own size; on a touch screen the text is never smaller than 16px. The `shortcut` hint keeps its own 12px.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"outlined"` \| `"filled"` | no | — | How the field is drawn, forwarded to the inner Input. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary the fill alone would lose. Left unset, the field follows its density: `filled` under `data-density="comfortable"`, `outlined` otherwise. |
| `class` | `string` | no | — | Additional class merged with `.cinder-search-field`. |
| `compactTouch` | `boolean` | no | — | Keep the medium face compact while extending its coarse-pointer hit area. |
| `disabled` | `boolean` | no | — | Disables the input and the clear button. |
| `id` | `string` | no | — | Stable id for the input element. Required when composing with `FormField`. |
| `name` | `string` | no | — | `name` attribute for form submission. |
| `placeholder` | `string` | no | — | Placeholder text. |
| `readonly` | `boolean` | no | — | Marks the input as read-only; the clear button becomes inert. |
| `shortcut` | `string` | no | — | Optional keyboard shortcut hint (e.g. `'⌘K'`). Rendered as a trailing `<kbd aria-hidden="true">` badge. The shortcut itself is not wired by this component. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Height step from the shared `--cinder-control-height-*` scale, forwarded to the inner Input: `sm` 28px, `md` 32px, `lg` 40px. |
| `value` | `string` | no | — | Bindable search value. |
| `onClear` | `(opaque)` | no | — | Fires when the clear button is clicked. Not expressible in JSON Schema; see the component types for the signature. |
| `onSearch` | `(opaque)` | no | — | Fires when the native `search` event triggers (Enter or programmatic dispatch). Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Fires on every keystroke with the current value. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
