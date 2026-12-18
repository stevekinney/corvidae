# QuotaMeter

<!-- generated:a11y-record:required -->

`QuotaMeter` presents quota usage, limits, reset dates, and unlimited states through `Meter`.

## Usage

```svelte
<script lang="ts">
  import { QuotaMeter } from '@lostgradient/cinder';
</script>

<QuotaMeter used={72} />
```

The label and a figure such as "72 of 100" sit above the bar, and numbers are formatted for the locale. Pass `labelVisible={false}` when a heading next to the meter already names it; the label stays the meter's accessible name.

The last tenth of a limit (`data-cinder-quota-state="near"`) fills the bar in the warning tone and adds "nearly full" to the accessible value, so a nearly full quota warns without the page writing it. A hard limit stops something when it is reached, so the bar fills in the danger tone. A fair-use guide stops nothing: pass `limitKind="soft"` and the figure reads "of about", and going past it fills the bar in the warning tone and adds "2,400 over" to the accessible value. Put what going over means in `children`, under the bar.

```svelte
<script lang="ts">
  import { QuotaMeter } from '@lostgradient/cinder';
</script>

<QuotaMeter
  used={12_400}
  limit={10_000}
  limitKind="soft"
  label="Emails sorted"
  resetsAt="2026-12-01"
>
  Past the guide. Sorting carries on, and nothing extra is charged.
</QuotaMeter>
```

`data-cinder-quota-state` on the root is `under`, `over` (usage at or past the limit) or `unlimited`, and `data-cinder-limit-kind` is `hard` or `soft`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-quota-meter`. |
| `label` | `string` | no | `"Quota"` | What is being measured, such as "Emails sorted". |
| `labelVisible` | `boolean` | no | `true` | Whether to render the label and the figure ("7,940 of about 10,000") above the bar. When false the label is only the meter's accessible name. |
| `limit` | `number` | no | `100` | The quota's limit. A non-positive or non-finite limit falls back to 100. |
| `limitKind` | `"hard"` \| `"soft"` | no | `"hard"` | How the limit behaves once usage reaches it. `hard` stops something, so reaching it fills the bar in the danger tone. `soft` is a fair-use guide that never stops anything: the figure reads "of about", and going past it fills the bar in the warning tone and says how far over it is. |
| `locale` | `string` | no | — | BCP-47 locale used for numbers and the reset date. Defaults to LocaleProvider, then the runtime locale. |
| `timeZone` | `string` | no | `"UTC"` | IANA time zone used for the reset date. |
| `unlimited` | `boolean` | no | — | Usage has no limit: no track is drawn, and the label row becomes a group that reads the amount used. |
| `used` | `number` | yes | — | Amount used so far. Non-finite and negative values are treated as zero. |
| `children` | `(opaque)` | no | — | Supporting text under the bar, such as what happens past the limit. Not expressible in JSON Schema; see the component types for the signature. |
| `resetsAt` | `(opaque)` | no | — | When usage resets. Included in the accessible value text. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
