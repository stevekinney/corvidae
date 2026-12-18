# StatisticGroup

Grid container that lays out multiple stat tiles with consistent spacing and alignment.

## Usage

`StatisticGroup` is a compound component. Import the parent and compose `StatisticGroup.Statistic` via the namespace API.

```svelte
<script lang="ts">
  import { StatisticGroup } from '@lostgradient/cinder';
</script>

<StatisticGroup label="This quarter" columns={3}>
  <StatisticGroup.Statistic label="Monthly revenue" value="$48,250" />
  <StatisticGroup.Statistic label="Active users" value={1289} />
  <StatisticGroup.Statistic label="Churn" value="2.1%" />
</StatisticGroup>
```

The leaf is also a named export of `@lostgradient/cinder`.

## Three statistics

A group of exactly three statistics never lays out as 2 + 1: it goes straight to one column instead. With `columns={3}` or the default `columns="auto"` it is three columns above 30rem of content width and one column at or below it, with no two-column step between. A three-statistic `auto` group in the `default` variant draws the same dividers as `columns={3}`: vertical between three columns, horizontal when stacked.

An automatic group of exactly four steps 1, 2, 4 columns and is never 3 + 1: one column below 33rem of content width, two from 33rem, and four from 67rem. Four statistics keep the two-column step in a fixed `columns={4}` group too, because 2 + 2 is even, and every other count keeps the layout it had. These are CSS quantity queries on the grid's children (`:has()`), with no script, so they follow the number of statistics that render. In the `default` variant an automatic group of four draws the same dividers as `columns={4}` at the equivalent layout: horizontal between stacked statistics below 33rem, a vertical rule at the end of each row of two from 33rem, and vertical rules between all four from 67rem.

In the `default` variant a divider under a stacked statistic sits midway between two statistics: the gap is split, half above the rule and half below it.

## Display size

A display band draws no `trend` sparkline, so the figure stays centred over its label. Set `size="display"` for a marketing stat band such as "400+ Projects completed": a large bold value in accent text, the label beneath it, centred cells and a roomier gap (and roomier card padding in `variant="cards"`). It is orthogonal to `variant`, which still owns the surface, dividers and edge, so it composes with every variant; `plain` is the usual choice on a page that already has its own surface, and the band takes a tint from a wrapper because `plain` has none. The value grows with the group's width, from the `4xl` size up to `4.5rem`. `size` only changes the existing `--cinder-statistic-*` custom properties, so the cells keep their four aligned rows.

The label is drawn under the value, but it stays first in the document, so each cell is named "Projects completed 400+".

```svelte
<script lang="ts">
  import { StatisticGroup } from '@lostgradient/cinder';
</script>

<StatisticGroup label="Highlights" columns={3} variant="plain" size="display">
  <StatisticGroup.Statistic label="Projects completed" value="400+" />
  <StatisticGroup.Statistic label="Client satisfaction" value="98%" />
  <StatisticGroup.Statistic label="Years in business" value={12} />
</StatisticGroup>
```

## Rendering and customization

The root `.cinder-statistic-group` receives `class`, `style`, and every other prop, carries `data-cinder-variant` and `data-cinder-columns`, and is the container that the column-collapse queries measure — so sizing the root (`style="inline-size: 20rem"`, a `max-inline-size` class) is what makes a fixed column count collapse. The cells render inside an inner `.cinder-statistic-group__grid`, which owns `display: grid`, the column template, and the gap. Target that element for layout overrides such as `grid-template-columns`; a `gap` override on the root does not reach it, but `--cinder-statistic-group-gap` set on the root does. Cells are `.cinder-statistic` inside the grid, so a direct-child selector reads `.cinder-statistic-group > .cinder-statistic-group__grid > .cinder-statistic`. Each cell spans four of the grid's row tracks as a subgrid (label, value, caption, change), so the stats in one row share those lines: a label that wraps makes its row of labels taller, and every value stays on its neighbours' line.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-statistic-group`. |
| `columns` | `1` \| `2` \| `3` \| `4` \| `"auto"` | no | `"auto"` | Grid column count. `'auto'` uses auto-fit with minmax for responsive layout. |
| `edge` | `"border"` \| `"shadow"` | no | `"border"` | With `variant="cards"`, the one edge each stat's card draws: a flat `'border'`, or a `'shadow'` with no visible border, as a raised card has. The other variants have their own borders and ignore it. |
| `label` | `string` | no | — | Optional accessible label for the whole stat set. When provided, the container becomes `role="group"` and uses this value as its accessible name. |
| `size` | `"default"` \| `"display"` | no | `"default"` | How large the statistics are; surfaced as `data-cinder-size` for `'display'`. `'default'` suits a dashboard. `'display'` is a marketing stat band: large bold values in accent text with the label beneath, centred items and generous spacing. It composes with every variant. |
| `style` | `string` | no | — | Inline style string applied to the `.cinder-statistic-group` root. |
| `variant` | `"default"` \| `"cards"` \| `"shared-borders"` \| `"plain"` | no | `"default"` | Visual variant; surfaced as `data-cinder-variant` for CSS styling. - `'default'` — the GroupedList's surface (the raised fill, no border, the surface radius), with dividers between stats when `columns` is a fixed count, or `'auto'` with exactly three or exactly four statistics. An auto group of three draws the dividers `columns={3}` does, and an auto group of four draws the dividers `columns={4}` does at the same layout. Any other `columns='auto'` has no dividers: an auto-fit grid's column count is unbounded, so CSS cannot tell which cells end a row. - `'cards'` — each stat gets a card of its own, with the one edge `edge` names. - `'shared-borders'` — single outer border with 1px gap dividers between stats. - `'plain'` — no surface, border, padding or divider, and values a step smaller, for a stat or two set in the page flow under a `Spotlight` without competing with it. |
| `children` | `(opaque)` | yes | — | Statistic children, typically one or more `<Statistic>` components. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-statistic-group-card-padding`
- `--cinder-statistic-group-gap`
- `--cinder-statistic-group-shared-cell-padding`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

- `StatisticGroup.Statistic` — a single metric with optional change indicator; see [`stat`](../statistic/README.md).

<!-- generated:subcomponents:end -->
