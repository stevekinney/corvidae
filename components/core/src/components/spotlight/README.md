# Spotlight

<!-- generated:a11y-record:required -->

`Spotlight` is the one focal value of a screen, such as "Ends in 45 min" or "2 need you". It is set at display size in the accent's text colour, so the screen's focus carries Cinder's colour; it is never underlined and never a link.

Show liveness with `status` and `statusLabel`, which draw a status dot and word above the value. The `caveat` snippet renders in warning text directly under the value and is where staleness goes ("Updated 12 min ago").

When the value is the title of what follows it ("2 need you" over the reviews that need you), give it an `action`, such as a `Link` in its `more` form to the page that holds the rest. It sits at the end of the value's first line, centred on it, as a section's action sits beside its heading, and drops to the next line only when the two do not fit side by side.

A value on its own is a fragment: "Its last 2 runs Failed" does not say what it measures. Pair it with a `status` and `statusLabel` that name the subject, or with a `caveat` that says what it is ("Checked 3 min ago"), so a reader never has to guess which number they are looking at. A badge inside the value reads at the small body size, not as a speck beside the display type.

## Usage

```svelte
<script lang="ts">
  import { Spotlight } from '@lostgradient/cinder';
</script>

<Spotlight value="Ends in 45 min" status="online" statusLabel="Live">
  {#snippet caveat()}Updated 12 min ago{/snippet}
</Spotlight>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caveatTone` | `"warning"` \| `"neutral"` | no | `"warning"` | What the caveat says. `warning` draws it in warning text, for a real caution such as "Data may be incomplete". `neutral` draws it in muted text, for a plain note such as "Updated 12 min ago", so amber is kept for what needs attention. |
| `class` | `string` | no | — | Custom class merged with `.cinder-spotlight`. |
| `status` | `"online"` \| `"offline"` \| `"warning"` \| `"danger"` \| `"info"` \| `"pending"` \| `"neutral"` \| `"success"` \| `"accent"` | no | — | Liveness of the value, drawn as a status dot with its word above the value. Set `statusLabel` to word it. Omit both for a value with no liveness. |
| `statusLabel` | `string` | no | — | The word beside the status dot, such as "Live" or "Paused". Left unset, a `status` draws the word its tone implies. |
| `action` | `(opaque)` | no | — | The value's action, such as a `Link` in its `more` form to the page that holds the rest ("Open Reviews"), when the value is the title of what follows it. It sits at the end of the value's first line, centred on it, as a section's action sits beside its heading, and drops to the next line only when the two do not fit side by side. Not expressible in JSON Schema; see the component types for the signature. |
| `caveat` | `(opaque)` | no | — | A caution or a note on the value, drawn directly under it. Warning text by default; see `caveatTone` for a plain note such as "Updated 12 min ago". Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | yes | — | The one focal value of the screen, such as "Ends in 45 min" or "2 need you". It is set at display size in the accent's text colour. A snippet must contain phrasing content, such as text and an inline badge. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
