# DatePicker

Controlled date/date-time picker that combines a text field, calendar trigger button, floating calendar, and optional time controls.

DatePicker owns the picker UI (decision B): it uses a text input and Cinder's Calendar as the single calendar surface. This avoids combining a browser-native date picker with the custom floating calendar. The text input keeps its label, description, and error semantics; a separate button owns the dialog trigger semantics. DatePicker handles parsing and keyboard input.

## Usage

```svelte
<script lang="ts">
  import { DatePicker } from '@lostgradient/cinder';

  let value = $state<string | undefined>('2026-06-29');
</script>

<DatePicker id="event-date" bind:value label="Event date" />
```

## Forms

Pass `name` and the field submits its visible text in a native form, such as `2026-06-29`, or `2026-06-29T09:30` when `granularity` is `'minute'`. That holds in server HTML that is never hydrated, where the text input is the way in and the calendar does not open. `required` makes the browser block an empty submission. An empty field submits an empty string, and a disabled one submits nothing.

The text is submitted as it stands, so validate it on the server: unhydrated, text that is not a date arrives as typed, as it would from any text input.

```svelte
<form method="post">
  <DatePicker id="due" name="due" label="Due date" required />
  <button type="submit">Save</button>
</form>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional classes for the root. |
| `description` | `string` | no | — | Helper text under the field. Left unset, the field names the format it accepts ("Format: YYYY-MM-DD") so the hint stays on the page once a value hides the placeholder; it is not shown when a custom `placeholder` is set. |
| `disabled` | `boolean` | no | — | Disable interaction. |
| `error` | `string` | no | — | Optional validation error text. |
| `granularity` | `"day"` \| `"hour"` \| `"minute"` \| `"second"` | no | — | Date-time precision. Defaults to day. |
| `id` | `string` | yes | — | Stable id for label/input/error wiring. |
| `label` | `string` | no | — | Field label text. |
| `labelVisible` | `boolean` | no | `true` | Whether the label is visibly rendered. Set `false` to visually hide it while keeping it available to assistive technology. |
| `max` | `string` | no | — | Maximum allowed value (same format as `value`). |
| `min` | `string` | no | — | Minimum allowed value (same format as `value`). |
| `name` | `string` | no | — | Submits the visible text under this name in a native form, including server HTML that never hydrates. The text is the value, such as `2026-06-29`, or what the person typed when that is not a date, so validate it on the server. |
| `placeholder` | `string` | no | — | Placeholder shown when empty. |
| `required` | `boolean` | no | — | Marks the field required, so the browser blocks an empty submission. |
| `value` | `string` | no | — | Controlled value as local ISO string. Bindable. |
| `onValueChange` | `(opaque)` | no | — | Called when the value changes. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
