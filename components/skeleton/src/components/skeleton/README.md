# Skeleton

Animated placeholder shape that fills content areas while data is loading.

## Usage

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton />
```

### Hold content under a bar

Pass a `holds` snippet to a single Skeleton when the placeholder needs to match the content's size and wrapping. The bar fits the content up to the available width and grows with its height. The held content is invisible, takes no focus and stays out of the accessibility tree. Pass `width` or `height` to override the corresponding dimension.

```svelte
<script lang="ts">
  import { Skeleton, Text } from '@lostgradient/cinder';
</script>

<Skeleton>
  {#snippet holds()}
    <Text variant="caption">Waiting for the next delivery attempt.</Text>
  {/snippet}
</Skeleton>
```

### Lines and variants

`lines` stacks text bars, and the last bar is shorter unless you pass `width`. `variant="card"` draws a heading bar and the lines inside a bordered card. Both match the real layout, so the page does not shift when content arrives:

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton lines={4} />
<Skeleton variant="card" lines={3} />
```

### Table variant

Use `variant="table"` while a `Table` with `fit` loads. Pass the loaded table's column labels in display order, the number of rows to reserve, and `selectable` when the table has a selection column. The placeholder uses Table's row and cell styles. In a narrow container, the first column's bar becomes the title and the remaining bars appear beside their column labels, including on the first paint.

`label` names the loading status for assistive technology and defaults to "Loading table".

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton
  variant="table"
  columns={[{ label: 'Namespace' }, { label: 'State' }, { label: 'Runs', align: 'end' }]}
  rows={3}
  selectable
  label="Loading namespaces"
/>
```

### Form variant

`variant="form"` draws `rows` fields, each a short label bar over a full-width control bar at the control height, for the input of a form that is still loading. It takes `stillLoadingAfter`, `onCancel` and `label` like the other groups.

```svelte
<Skeleton
  variant="form"
  rows={2}
  label="Reading the workflow"
  stillLoadingAfter={10000}
  onCancel={stop}
/>
```

### List variant

`variant="list"` draws the placeholder for a status-first list in the real layout: a bordered surface of `rows` rows (default 3), each with the 8rem status column reserved, two text bars and a time bar at the right. No leading circle or avatar is drawn, so nothing shifts when the data arrives. `dayBand` adds a ruled placeholder above the rows for a list grouped by day; a page that knows the day it is about to list passes `dayBandLabel="Today, Monday, Nov 2"` and `dayBandDetail="Central time"`, and the placeholder draws that text in place of the bar using Cinder’s [group label pattern](../../../../core/documentation/interface-guide.md#group-labels). On a narrow container the status bar drops under the text bars, as a stacked list item does on a phone.

`label` names the loading region (for example `"Loading agents"`). The bars stay hidden from assistive technology, no spinner is drawn, and the name is announced politely when the rows appear:

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton variant="list" rows={3} dayBand label="Loading runs" />
```

### Grouped variant

`variant="grouped"` is the placeholder for a `GroupedList`: `rows` rows (default 3) of two text bars on the same rounded raised surface, with no border and separators that start at the text. `edged={false}` matches a `GroupedList` with `edged={false}`: no edge in either theme and the `--cinder-surface-inset` tint, with a border kept under forced colors. Each bar sits in a line box of the text it stands for, so a placeholder row is as tall as a row with a title and a subtitle. `action` adds a block the height of a small button at the end of each row, for a list whose rows end in text actions; in a row narrower than 26rem, as on a phone, the block drops under the text at its own width, starting at the text's leading edge, where the buttons go. `leading` adds a block in each row's leading slot, with a grouped-list row's metrics, so the bars start where the text of rows that lead with something starts; `leadingKind` says what, as `GroupedListItem`'s does: a 16px glyph (`'icon'`, the default, in the 28px slot with its 12px gap), an avatar, a picture (`'media'`) or a control. It works with `timed` rows too; `trailing` adds a short bar at the end of the title's line, standing for a trailing value such as a time, which stays on that line at every width. `chevronColumn` ends that bar before the row's chevron column, for a list whose rows draw a chevron or keep its column, so the bar ends where the times do. All three are off unless asked for. `label` and the loading rules work as they do for the list variant:

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton variant="grouped" rows={2} action label="Loading reviews" />
<Skeleton
  variant="grouped"
  rows={3}
  leading
  trailing
  chevronColumn
  label="Loading recent activity"
/>
```

For a time-led list, pass `timed`: each row is drawn in `GroupedListItem`'s own time-led layout, so its lead column, its narrow form and its separator match the loaded rows.

```svelte
<Skeleton variant="grouped" timed trailing chevronColumn rows={4} label="Loading places" />
```

For a `GroupedList` with `timeColumn="widest"`, pass the same `timeColumn` here and set `--cinder-grouped-list-item-time-column-min-width` on an ancestor both share. A placeholder cannot know the loaded windows, so its column is that minimum.

### Loading rules

Cinder's loading rules are timing rules, and Skeleton implements them so each view does not rebuild them:

- Show nothing for the first 300 ms, so a fast load never flashes a placeholder (`delay={300}`).
- Show the skeleton in the real layout until 10 seconds have passed.
- After 10 seconds, add a "Still loading" status with a Cancel button (`stillLoadingAfter={10000}` and `onCancel`).

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';

  let loading = $state(true);
</script>

{#if loading}
  <Skeleton lines={5} delay={300} stillLoadingAfter={10000} onCancel={() => (loading = false)} />
{/if}
```

The status is Skeleton's own line at the top of its placeholder, at the inline start, and never a banner: after a long wait it is the first thing in view, never cut off below a page of placeholders. It takes the place of the first placeholder rather than being inserted above it, so nothing moves when it appears or when the data arrives: in the grouped and list variants it lies over the first row, whose bars give way to it. In a group of bars, a card or a form it lies over the placeholder from its top (inside a card's padding, on its surface) and the bars give way to it, so the group keeps its height. The header and filters of the page stay live. The default text is the shared line, "Still loading. This is taking longer than usual."; a page replaces it with its own noun through `stillLoadingLabel`, for example "Still loading runs. This is taking longer than usual.". Cancel is a ghost button that appears only when `onCancel` is set.

When the loading state is the shape of a whole page (real labels and headings with placeholder values and rows), give the Skeleton `children`. The custom group has zero gap between blocks. Set spacing in the page layout. The group is marked busy and keeps the timing: nothing is drawn until `delay`, and the status line leads the content, above it. Give the page's first placeholder block `holdsStatusLine` and the line takes that block's place instead, in a box as tall as the block, so the page does not move when the line appears. Draw each placeholder block with a Skeleton of its own; text in the children is read as written.

```svelte
<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton
  delay={300}
  stillLoadingAfter={10000}
  stillLoadingLabel="Still loading Home. This is taking longer than usual."
  onCancel={() => console.log('cancel')}
>
  <div style="display: grid; gap: var(--cinder-space-3)">
    <p>Monday, Nov 2</p>
    <h2>Needs you</h2>
    <Skeleton height="2.5rem" />
  </div>
</Skeleton>
```

Both timers start when the Skeleton mounts, so render it only while the request is pending and unmount it when the request settles. Unmounting clears the timers. `stillLoadingAfter` counts from mount, not from the end of `delay`. Without `delay` or `stillLoadingAfter` a Skeleton renders immediately and never shows a status, exactly as a plain block always has.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `action` | `boolean` | no | `false` | Draw a block the size of a small button at the end of each row when `variant` is `'grouped'`, for a grouped list whose rows end in text actions. In a row narrower than 26rem, as on a phone, the block drops under the text at its own width, starting at the text's leading edge, where the real buttons go. Ignored by other variants. |
| `cancelLabel` | `string` | no | `"Cancel"` | Label of the Cancel button in the "Still loading" status. |
| `chevronColumn` | `boolean` | no | `false` | With `trailing`, end the trailing bar before a grouped-list row's chevron column (the 16px chevron and its gap), so the bar ends where the trailing value of a row that draws a chevron, or keeps its column with `GroupedListItem`'s `chevronColumn`, ends. Ignored without `trailing` and by other variants. |
| `class` | `string` | no | — | Additional class merged onto the root element: `.cinder-skeleton` for a single block, or `.cinder-skeleton-group` when `lines`, `variant`, or `stillLoadingAfter` render a group. |
| `columns` | ({ align?: `"start"` \| `"end"`; label: `string` })[] | no | — | Table column labels and alignment, in display order. The first column is the stacked row's title. |
| `dayBand` | `boolean` | no | `false` | Draw a ruled day heading with one bar above the rows when `variant` is `'list'`, the placeholder for a list that groups its rows by day. Ignored by other variants. |
| `dayBandDetail` | `string` | no | — | The text at the end of the day band, such as the zone its times are in ("Central time"). It is drawn only with `dayBandLabel`. |
| `dayBandLabel` | `string` | no | — | The text of the day heading when the page knows which day it will list ("Today, Monday, Nov 2"). The placeholder draws it in DataList’s group-label type in place of the bar. Setting it draws the heading without `dayBand`. Ignored by variants other than `'list'`. |
| `delay` | `number` | no | `0` | Milliseconds to wait after mounting before anything renders. A load that finishes inside the delay never flashes a placeholder. Use `300` for the Cinder loading rule. |
| `detailLine` | `boolean` | no | `false` | Draw a third bar under each row's two lines when `variant` is `'list'`, for a list whose rows carry a `detail` line (a phone's Schedules rows say why a schedule will not run and what happened last). Without it a row of three lines would load at half as much again as its placeholder. Ignored by other variants. |
| `divided` | `boolean` | no | `true` | With `false` and `variant` `'grouped'`, draw no line between rows, as a `GroupedList` set to `divided={false}` does. |
| `edged` | `boolean` | no | `true` | With `false` and `variant` `'grouped'`, draw no edge around the rows and take the `--cinder-surface-inset` tint, as a `GroupedList` set to `edged={false}` does. Forced colors still draws a border. Ignored by other variants. |
| `framed` | `boolean` | no | `false` | Draw the list's own border and rounded corners when `variant` is `'list'`. A placeholder draws a frame only when the list it stands for does, so the default is none: a status-first list sits flat on its page, and a frame that vanished when the rows arrived would be a jump. Turn it on for a list that draws its own frame. Ignored by other variants. |
| `height` | `string` | no | — | CSS height value applied as an inline style on the skeleton block (e.g. `'1rem'`, `'48px'`). |
| `holdsStatusLine` | `boolean` | no | `false` | For a single block inside a page's own placeholder (the `children` of a Skeleton with `stillLoadingAfter`): the group's "Still loading" line takes this block's place when it appears, in a box as tall as the block, instead of being drawn above the page. Mark the first placeholder of the page, so nothing moves when the line appears or when the data arrives. Without a group that shows the line, the block is drawn as usual. |
| `label` | `string` | no | — | Accessible name of the loading region, announced politely once the placeholder appears (for example `'Loading agents'`). The placeholder bars stay hidden from assistive technology and no spinner is drawn. Applies to the grouped variants; omit it when the surrounding region already says what is loading. The table variant defaults to `'Loading table'`. |
| `leading` | `boolean` | no | `false` | Draw a leading block in each row when `variant` is `'grouped'`, in a grouped-list row's own leading slot, so the bars start where the row's text starts, for a list whose rows lead with a glyph or a picture. `leadingKind` sizes it. Ignored by other variants. |
| `leadingKind` | `"icon"` \| `"avatar"` \| `"media"` \| `"control"` | no | `"icon"` | With `leading`, what the list's rows lead with, as `GroupedListItem`'s `leadingKind`: a 16px glyph (`'icon'`), a 40px avatar, a 56px picture (`'media'`) or a 20px checkbox or radio (`'control'`). |
| `lines` | `number` | no | `1` | Number of text bars to stack. More than one renders a group, and the last bar is shorter unless `width` is set. Clamped to between 1 and 20. |
| `radius` | `string` | no | — | CSS border-radius value applied as an inline style, overriding the default pill shape (e.g. `'4px'`, `'50%'`). |
| `rows` | `number` | no | `3` | Number of fields to draw when `variant` is `'form'`, of list rows when it is `'list'`, and of grouped-list rows when it is `'grouped'`, or of table rows when it is `'table'`. A list row keeps the 8rem status column reserved, then shows two text bars and a time bar, with no leading circle, so nothing shifts when data arrives. Clamped to between 1 and 20. Ignored by other variants. |
| `selectable` | `boolean` | no | `false` | Reserve Table's leading selection column when `variant` is `'table'`. |
| `statusColumn` | `boolean` | no | `true` | Keep the 8rem status column that every status-first list shares when `variant` is `'list'`. Turn it off for a list whose rows do not lead with a status word, such as a card of problems with a glyph and an action: the marker then sits right before the text, so the placeholder matches the row it stands for. Ignored by other variants. |
| `statusMarker` | `"bar"` \| `"dot"` | no | `"bar"` | What fills the status column of each row when `variant` is `'list'`. `'bar'` is a short bar where the status word reads; `'dot'` is a small circle where the status dot sits. The column keeps its width either way, so nothing shifts when data arrives. Ignored by other variants. |
| `stillLoadingAfter` | `number` | no | — | Milliseconds after mounting at which a "Still loading" status replaces silence, with a Cancel button when `onCancel` is set. Counted from mount, not from the end of `delay`. Use `10000` for the Cinder loading rule. Omit to never show the status. |
| `stillLoadingLabel` | `string` | no | `"Still loading. This is taking longer than usual."` | Text of the "Still loading" status. Pages replace the default with their own noun, for example `'Still loading runs. This is taking longer than usual.'`. |
| `timeColumn` | `"fixed"` \| `"widest"` | no | `"fixed"` | With `timed`, size the placeholder's time column as a `GroupedList` with the same `timeColumn` does. `widest` draws it as wide as its bars and at least `--cinder-grouped-list-item-time-column-min-width`, so set that minimum to the list's. |
| `timed` | `boolean` | no | `false` | Draw each row as a `GroupedListItem`'s time-led row when `variant` is `'grouped'`: a window bar over a caption bar in the lead column, then the name, trailing (with `trailing`) and subtitle bars, in the real row's own layout. `chevronColumn` keeps a linked row's chevron column and `leading` draws the leading slot; `action` draws no button, and only tells a `widest` row where to stack. |
| `trailing` | `boolean` | no | `false` | Draw a short bar at the inline end of each row's title line when `variant` is `'grouped'`, standing for a trailing value such as a time. It is the height of small text and stays on the title's line at every width, unlike `action`'s button block. Ignored by other variants. |
| `variant` | `"row"` \| `"card"` \| `"list"` \| `"grouped"` \| `"form"` \| `"table"` | no | `"row"` | Shape of the group. `'row'` stacks the bars directly; `'card'` wraps a heading bar and the `lines` bars in a bordered card; `'list'` draws `rows` status-first list rows; `'grouped'` draws `rows` grouped-list rows; `'form'` draws `rows` fields, a label bar over a control bar each; `'table'` draws `rows` rows using Table's wide and stacked layouts. |
| `width` | `string` | no | — | CSS width value applied as an inline style on the skeleton block (e.g. `'200px'`, `'100%'`). |
| `children` | `(opaque)` | no | — | The page's own placeholder, drawn instead of the bars, for a loading state whose shape is a whole page (real labels and headings with placeholder values and rows). The group still owns the timing: nothing is drawn until `delay` has passed, and the "Still loading" status leads the content, above it, after `stillLoadingAfter`, or takes the place of the block marked `holdsStatusLine`. The group is marked busy while it shows and adds no gap between blocks. Set spacing in the page layout and draw each placeholder block with a `Skeleton` of its own. Assistive technology reads the content as written. Not expressible in JSON Schema; see the component types for the signature. |
| `holds` | `(opaque)` | no | — | Content sized under a single bar. The content is hidden and inert, and measures the bar within the available width. Explicit `width` and `height` override the measured dimensions. Not expressible in JSON Schema; see the component types for the signature. |
| `onCancel` | `(opaque)` | no | — | Called when the Cancel button in the "Still loading" status is pressed. The button renders only when this is set. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
