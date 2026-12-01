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

Three statistics never lay out as 2 + 1: they go straight to one column instead. A fixed `columns={3}` group is three columns above 30rem of content width and one column at or below it, with no two-column step between. A `columns="auto"` group with exactly three statistics is one column until three 16rem tracks and the gaps between them fit (50rem of content width), then three columns, so it never stops at two. Four statistics keep the two-column step, because 2 + 2 is even, and other counts keep `auto-fit`. The exactly-three case is a CSS quantity query on the grid's children (`:has()`), with no script, so it follows the number of statistics that render.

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
| `style` | `string` | no | — | Inline style string applied to the `.cinder-statistic-group` root. |
| `variant` | `"default"` \| `"cards"` \| `"shared-borders"` \| `"plain"` | no | `"default"` | Visual variant; surfaced as `data-cinder-variant` for CSS styling. - `'default'` — the GroupedList's surface (the raised fill, no border, the surface radius), with dividers between stats when `columns` is a fixed count. `columns='auto'` has no dividers: an auto-fit grid's column count is unbounded, so CSS cannot tell which cells end a row. - `'cards'` — each stat gets a card of its own, with the one edge `edge` names. - `'shared-borders'` — single outer border with 1px gap dividers between stats. - `'plain'` — no surface, border, padding or divider, and values a step smaller, for a stat or two set in the page flow under a `Spotlight` without competing with it. |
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
