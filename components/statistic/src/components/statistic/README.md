# Statistic

Single metric tile displaying a labelled numeric value with optional trend or unit.

## Choosing this component

- Surfacing a single KPI or headline number in a dashboard or summary card (revenue, users, uptime).
- Pairing related figures — wrap multiple `Statistic` tiles in [`StatisticGroup`](../statistic-group/README.md) for consistent grid layout.
- Showing a trend or change value alongside the primary number via the `change` prop.

## Choosing something else

- Code-change line counts (+/- additions and removals) — use [`DiffStatistics`](../../../../diff-statistics/src/components/diff-statistics/README.md), which is purpose-built for that display.
- Long lists of data points — use a [`Table`](../../../../table/src/components/table/README.md) or [`DataList`](../../../../data-list/src/components/data-list/README.md) instead.

## Related components

- [`StatisticGroup`](../statistic-group/README.md) — grid wrapper for multiple `Statistic` tiles with shared layout.
- [`DiffStatistics`](../../../../diff-statistics/src/components/diff-statistics/README.md) — specialised display for added, modified, and removed line counts.

## Usage

`Statistic` is a compose-only leaf of [`StatisticGroup`](../statistic-group/README.md). The idiomatic API is `StatisticGroup.Statistic`, reached through the parent namespace — see the [statistic-group README](../statistic-group/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

## Theming

With no `theme`, Statistic paints its value from `--cinder-text-default` and its label, icon, and change description from `--cinder-text-muted`, keeping the background transparent. The muted token is what separates the label from the value, so it is a real token rather than an opacity on inherited text — the label is body text and has to clear the 4.5:1 contrast floor on its own.

Pass a partial `theme` when a statistic needs an explicit local foreground, muted color, or background — on a custom-coloured panel, for instance. Supplying a `theme` switches the omitted fields back to inheriting `currentColor` from the surrounding application, so a partial theme never mixes your explicit colours with the global tokens: `theme={{ foreground: 'white', background: 'black' }}` leaves the label inheriting white rather than dropping the app's dark muted token onto a black surface. To make an unthemed-looking Statistic follow an ancestor's `color` instead of the tokens, ask for it explicitly with `theme={{ foreground: 'currentColor', muted: 'currentColor' }}`.

Change direction remains visible through its arrow glyph, signed value, description, and screen-reader text rather than color alone. The colour comes from `change.sentiment` (`good`, `bad` or `neutral`, defaulting to `neutral`), not from the direction: a falling churn rate or a shorter time to ship is `direction: 'down'` with `sentiment: 'good'`, and a rising error count is `direction: 'up'` with `sentiment: 'bad'`.

## Attention dot

Set `attention` to draw an amber dot before the label when the value is a non-zero bad count, such as items waiting on you or missed schedule runs. Leave it off for a zero count and for a healthy one, so a dot always means there is something to look at. The dot is decorative (`aria-hidden`) and is drawn with `Highlight` under forced colors; the label wording carries the meaning, so write the label to say what the count is.

```svelte
<script lang="ts">
  import { Statistic } from '@lostgradient/cinder';
</script>

<Statistic label="Needs you" value={2} attention />
<Statistic label="Failed in 24 hours" value={0} />
```

## Loading

Set `loading` while the figure is still being read. The label stays real text, a placeholder block holds the place of the value, and the caption is left out, so a count never reads as zero while it waits for its data. The group is marked busy and is named by its label alone. Inside a [`StatisticGroup`](../statistic-group/README.md) the tiles keep their card chrome, so the layout does not move when the numbers arrive.

```svelte
<script lang="ts">
  import { Statistic } from '@lostgradient/cinder';
</script>

<Statistic label="Running now" value={0} loading />
```

A loading statistic keeps the shape of the loaded one when you tell it what that shape is. Set `loadingCaption` when the loaded statistic will show a caption: a placeholder line of the caption's size stands in its place, so the tile is as tall while it loads. Set `loadingValueWidth` to a CSS length near the figure's width (`6ch` for "1,204") so the value's bar matches it. Both apply only while `loading`.

```svelte
<script lang="ts">
  import { Statistic } from '@lostgradient/cinder';
</script>

<Statistic label="Failed calls" value="" loading loadingCaption loadingValueWidth="5ch" />
```

## Trend

Pass `trend` a short series, such as the last seven readings, to draw a small sparkline with a soft area under it. It takes its colour from the `sentiment` of `change` (success for good, danger for bad, muted for neutral or no change), so a falling churn rate with `sentiment: 'good'` draws green. A flat series draws only its line, centred, with no area under it. Entries that are not finite numbers are dropped first, and a series of fewer than two points draws nothing.

A free statistic with a trend has a minimum inline size of 8rem, because it is a query container and containment would otherwise collapse a shrink-to-fit item. The sparkline sits beside the value when the statistic is at least 14rem wide and under it when narrower; inside a [`StatisticGroup`](../statistic-group/README.md) it always sits in the value row so the cells keep their four aligned rows. Size it with `--cinder-statistic-trend-width` and `--cinder-statistic-trend-height`.

The sparkline is decorative and hidden from assistive technology. Say the movement in words in `change` and `caption`.

```svelte
<script lang="ts">
  import { Statistic } from '@lostgradient/cinder';
</script>

<Statistic
  label="Revenue"
  value="$48,250"
  trend={[31, 34, 33, 38, 41, 44, 48]}
  change={{ value: '4.75%', direction: 'up', description: 'from last month' }}
  caption="Rising for seven weeks"
/>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aligned` | `boolean` | no | — | Takes its label, value and caption rows from the parent grid, so statistics side by side in one row line up their labels, figures and captions however a label wraps. The parent must be a grid; give each row of statistics its own track (the statistic spans three). |
| `attention` | `boolean` | no | — | Draws an amber attention dot before the label. Set it only when the value is a non-zero bad count (such as missed runs or items waiting on you), never on a zero or a healthy count. The dot is decorative: the label wording carries the meaning. |
| `caption` | `string` | no | — | A short muted line under the value that says what it means in words, such as "Nothing is running", "An approval and a question" or "3 done, 2 waiting on you". It describes the group for assistive technology, so state it as a sentence fragment that stands on its own. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-statistic`. |
| `label` | `string` | yes | — | Short label describing the metric, e.g. "Monthly Revenue". |
| `loading` | `boolean` | no | — | Whether the figure is still being read. The label stays real text, a placeholder block stands where the value will be and the caption is left out, so a count never reads as zero while it waits for its data. The group is marked busy and says nothing of a value. |
| `loadingCaption` | `boolean` | no | `false` | While `loading`, keeps a placeholder line where the caption will be, so a statistic whose loaded form has a caption is as tall while it loads and nothing moves when the data arrives. Set it when the loaded statistic will show a caption. It has no effect when `loading` is false. |
| `loadingValueWidth` | `string` | no | `"3rem"` | While `loading`, the width of the placeholder bar that stands where the value will be, as a CSS length (`'6ch'`, `'5rem'`), so the bar matches the figure it stands in for. It has no effect when `loading` is false. |
| `style` | `string` | no | — | Inline style string applied to the `.cinder-statistic` root. |
| `theme` | { background?: `string`; foreground?: `string`; grid?: `string`; muted?: `string`; palette?: `string`[] } | no | — | Partial visual theme override. Omitted fields inherit the surrounding application. |
| `trend` | `number`[] | no | — | A short series drawn as a small decorative sparkline beside or under the value, coloured by the sentiment of `change`. It needs at least two finite points (other entries are dropped first) and draws nothing with fewer. It is hidden from assistive technology, so state the movement in `change` and `caption`. |
| `value` | `string` \| `number` | yes | — | The statistic. Strings rendered verbatim; numbers formatted via formatNumber. |
| `valueLocale` | `string` | no | — | Locale forwarded to formatNumber. Defaults to the nearest LocaleProvider locale, then en-US. |
| `change` | `(opaque)` | no | — | Optional change indicator with direction and accessible wording. Not expressible in JSON Schema; see the component types for the signature. |
| `icon` | `(opaque)` | no | — | Optional leading icon snippet (decorative — wrapper is aria-hidden). Not expressible in JSON Schema; see the component types for the signature. |
| `valueFormatOptions` | `(opaque)` | no | — | Intl.NumberFormat options applied only when `value` is a number. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-statistic-change-font-size`
- `--cinder-statistic-change-gap`
- `--cinder-statistic-column-gap`
- `--cinder-statistic-label-font-size`
- `--cinder-statistic-row-gap`
- `--cinder-statistic-trend-height`
- `--cinder-statistic-trend-width`
- `--cinder-statistic-value-font-size`
- `--cinder-statistic-value-font-weight`
- `--cinder-statistic-value-line-height`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
