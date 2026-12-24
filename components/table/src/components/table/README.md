# Table

Full data table with header, body, and optional footer for structured tabular content.

See the [tabular family boundaries](https://github.com/stevekinney/cinder/blob/main/docs/decisions/tabular-families.md) for when to choose Table versus DataTable or DataGrid. Table is the nearest choice when you need custom native-table markup; use DataTable for runtime columns/rows and DataGrid for interactive grid semantics.

## Usage

`Table` is a compound component. Import the parent and compose its leaves via the namespace API: `Table.Header`, `Table.HeaderCell`, `Table.Body`, `Table.Row`, and `Table.Cell`.

```svelte
<script lang="ts">
  import { Table } from '@lostgradient/cinder';

  const people = [
    { name: 'Ada Lovelace', role: 'Mathematician', commits: 142 },
    { name: 'Grace Hopper', role: 'Computer Scientist', commits: 98 },
  ];
</script>

<Table caption="Recent contributors">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Name">Name</Table.HeaderCell>
      <Table.HeaderCell label="Role">Role</Table.HeaderCell>
      <Table.HeaderCell label="Commits" align="right">Commits</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each people as person (person.name)}
      <Table.Row>
        <Table.Cell>{person.name}</Table.Cell>
        <Table.Cell>{person.role}</Table.Cell>
        <Table.Cell align="right">{person.commits}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
```

A table scrolls by default. The Table root stays a native `<table>`; Cinder generates a focusable `.cinder-table-scroll` wrapper that owns the frame (the border, the radius and the clip) and the horizontal overflow, with a visible scrollbar and a fade at the inline end, so the page never scrolls sideways. The frame is the GroupedList's surface: the raised fill, no visible border, the surface radius, and a 16px inset on each row's first and last cells. The wrapper's width is always its container's, never its table's, so a table in a grid or flex column scrolls inside its frame rather than widening the column. Use `scrollContainerProps` to label, style, or override attributes on that generated wrapper. When `stickyHeader` is set, the generated wrapper is the sticky header's scroll container; set a bounded block size on `scrollContainerProps` when the table should scroll vertically inside that wrapper.

Set `current` on the row that belongs to an open review or detail pane. Current rows use an 18% tint of `--cinder-accent-solid` in both table and stacked card layouts, including on hover. An open DataTable row shares this tint.

Set `attached` on a row that belongs to the row before it, such as a full-width note about that row. No divider falls between the two, so the divider under the attached row is the pair's, in the table and in both stacked forms. Hovering either row tints both, and an open or current row's tint covers its attached row. In a selectable table an attached row takes no selection props and keeps the selection column with an empty cell: the row before it is the one selected.

```svelte
<Table.Row>
  <Table.Cell>claude-sonnet-5-5</Table.Cell>
  <Table.Cell align="right">42</Table.Cell>
</Table.Row>
<Table.Row attached>
  <Table.Cell colspan={2}>
    <Callout variant="warning">Partial data: the logs for 14 December are still importing.</Callout>
  </Table.Cell>
</Table.Row>
```

### Theme column headers

Use the `--cinder-table-header-*` tokens on an ancestor to style the column headings independently of the body. The header background paints over the table’s existing header surface, so a sticky header keeps its backdrop when you use a translucent color. Use the padding tokens for the table’s density. The selection cell keeps padding sized for its checkbox. [Table header tokens](../../documentation/tokens.md#table-header)

### Tables with controls

A table whose cells hold controls (a select, a switch, a checkbox, a button) stacks instead of scrolling. Set `controls` on every cell in a column of controls, and `controls="fit"` for a control that keeps its own size. Below `stackBelow` (640px), measured on the table's own container, each row becomes a card with the name and its muted detail on the first line and the controls full width at 44px beneath.

```svelte
<Table caption="Tool access">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Tool">Tool</Table.HeaderCell>
      <Table.HeaderCell label="Risk">Risk</Table.HeaderCell>
      <Table.HeaderCell label="On">On</Table.HeaderCell>
      <Table.HeaderCell label="Asks">Asks</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each tools as tool (tool.id)}
      <Table.Row>
        <Table.Cell as="th">{tool.name}</Table.Cell>
        <Table.Cell>{tool.risk}</Table.Cell>
        <Table.Cell controls="fit"><Checkbox aria-label={`Allow ${tool.name}`} /></Table.Cell>
        <Table.Cell controls>
          <Select id={`asks-${tool.id}`} label={`${tool.name} asks`} options={asks} />
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
```

### Stacked on the first paint

CSS chooses whether a table stacks, by a size container query on the table's own container, so the HTML a server renders is already the stacked form on a phone, with no script. Every body cell carries its column's label in that HTML, from its header cell's `label`, so every `Table.HeaderCell` takes a required `label`: usually its own text, `''` for a column with no name. It is required on every table, because a header cell cannot tell whether its table can stack, and a table may gain `fit` later. A `fit` table's card title and empty-cell marks and its table roles are in the server HTML too. A stacked sortable `fit` table sorts from one control above its cards. The server renders that control before the header cells that list its options, so set `sortable` on a `fit` Table with a sortable header cell: the server HTML then holds the control's row, CSS shows it only in the card form, and hydration fills in its options without moving the rows. DataTable sets it from its columns, and a sortable header cell in a `fit` Table without it warns in development. Script still adds what CSS can't do after hydration: the sort control's options, the sort buttons held out of the tab order, and the title tooltip. A loading row of skeletons takes the `stack` roles of the row it stands in for, so its lines match when the data arrives. A `stackBelow` other than the defaults and `640px` brings its rules in a small inline `<style>`, so a page's content security policy must allow inline styles for it.

### Telling whether a cell is a stacked title

A `fit` Table's server HTML marks one cell of each row with `data-cinder-stack-title`, the cell that is the row's card title if the table stacks: CSS needs the mark on a phone's first paint, and a server cannot know the width, so a wide table carries the marks too. The mark alone does not say the cell is acting as a title. Once script runs, a table that stacks into flat rows carries `data-cinder-stack-card` on its `<table>` (and `data-cinder-stacked` for either stacked form), written from the width of the table's own container, and a wide table carries neither. A cell is a stacked card title when both are there:

```ts
const isStackedTitle = (cell: Element) =>
  cell.hasAttribute('data-cinder-stack-title') &&
  cell.closest('table')?.hasAttribute('data-cinder-stack-card') === true;
```

The table's attributes follow the container as it resizes, so no consumer has to measure the header. They are a hook for scripts and tests, never for layout: before script runs, only the server HTML's marks and the container query decide what is drawn.

### The form a table may take

A table's own `:has()` selectors would restyle every row each time a cell is added to it, about 500 ms for a 150-row event log, so Table writes the form it may take on itself, in the server's HTML and as cells come and go: `data-cinder-stack-form` is `card` for a `fit` table with no control that fills its cell, `control` for a `fit` table with one and for any other table with a `controls` cell, and `none` for a table that never stacks. The stacking rules read only that attribute. Do not set it yourself.

### Tables that fit

A records table whose values can be very long (a storage key, a URL, a model identifier) sets `fit`. The table fills its container with a fixed layout, so a value never widens it: a `truncate` cell ends its text with an ellipsis at its column's width and keeps the whole value in a tooltip a focus or a hover opens, and every other cell wraps. To size a column whose content never wraps (a status badge, a date, a short identifier with its copy button) by that content, set `sizing` on its header cell, as the next section shows; `<col>` widths still set an exact share where one is known. When the columns need more room than a phone has, set a `min-inline-size` on the table: below that floor the table scrolls inside its frame because of its column count, never because of a value.

```svelte
<Table caption="Stored values" fit style="min-inline-size: 24rem">
  <colgroup>
    <col style="width: 75%" />
    <col style="width: 25%" />
  </colgroup>
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Key">Key</Table.HeaderCell>
      <Table.HeaderCell label="Size" align="right">Size</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each values as value (value.key)}
      <Table.Row>
        <Table.Cell truncate>{value.key}</Table.Cell>
        <Table.Cell align="right">{value.size}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
```

Below `stackBelow` a `fit` table stacks into flat rows. They draw no fill and no frame, so each row starts on the content's leading edge, the same edge as the heading above it, and keeps a small gap at its trailing edge for a control. The hover, open and current tint and a linked row's focus ring reach 12px past the row's start, so the tint never starts at the title's first glyph. The scroll box makes room for that 12px outside the content edge, so nothing clips it.

### Short columns sized to their content

By default the columns of a `fit` table share its width equally, so a one-word status column is as wide as a sentence beside it. Set `sizing` on each header cell to size the columns by what they hold. A `sizing="content"` column, for a status word, a badge, an identifier or a count, is as wide as its widest header or cell, never wider than half the table, and its cells never wrap: a value longer than half the table ends in an ellipsis, with the whole value in a tooltip. A cut cell's text and the cell clip with a margin (16px on the text, 10px on the cell), so a link or a button inside, such as a copy button after a value, keeps its touch reach on every side while the text still ends in an ellipsis at its box. A `sizing="fill"` column, for prose, takes the width the content columns leave and wraps there. Its text runs the full width of the column: a cell holds one finding, not running text, so the prose measure doesn't apply. No width is guessed in advance, so the layout stays right when a badge or a sentence changes length, and the table still never scrolls sideways. DataTable takes the same `sizing` on a column definition.

```svelte
<Table caption="Connection checks" fit>
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Check" sizing="content">Check</Table.HeaderCell>
      <Table.HeaderCell label="Result" sizing="content">Result</Table.HeaderCell>
      <Table.HeaderCell label="What it found" sizing="fill">What it found</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each checks as check (check.check)}
      <Table.Row>
        <Table.Cell as="th">{check.check}</Table.Cell>
        <Table.Cell><Badge>{check.result}</Badge></Table.Cell>
        <Table.Cell>{check.found}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
```

The leaves are also named exports of `@lostgradient/cinder`.

### Top-aligned rows

Body cells are centred in their row. When a row's cells differ in height (a name over its provider, a figure with a note under it, a list of versions), centred cells put each first line at a different height. Set `verticalAlign="top"` on the Table to put every body cell's first line at the top of its row, so a reader follows one line across it. A `TableCell` takes `verticalAlign` too, to set one cell apart from its table. Header cells are not affected.

```svelte
<Table caption="Models" verticalAlign="top">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Model">Model</Table.HeaderCell>
      <Table.HeaderCell label="Failed calls" align="right">Failed calls</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell>
        claude-sonnet-5-5
        {#snippet detail()}<div>Anthropic</div>{/snippet}
      </Table.Cell>
      <Table.Cell align="right">1,204</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table>
```

## Responsive columns

Set `hideBelow` on a `Table.HeaderCell` to hide the header and its body cells when the table container is narrower than 40rem (`sm`), 56rem (`md`) or 72rem (`lg`). The query measures the scroll box, so opening a drawer can hide columns even on a wide viewport. With scrolling disabled, the query measures the table's outer wrapper.

Use `showOnly="stacked"` for a field that appears only in a stacked row, with its header's `label`. Use `showOnly="table"` for a column that appears only in the table form. Table stacks at the same breakpoints as before, and `hideBelow` leaves stacked fields visible. Cells that span columns keep their existing visibility. DataTable accepts both props on its column definitions.

### Stacked card titles and selection

Set `labelStackedTitle` on a `fit` Table to show the column's label above each stacked card title. It defaults to `false`. A selectable card puts the row checkbox at the trailing edge of the title line, with a 44px touch target. The column header's select-all checkbox is hidden in the card layout.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caption` | `string` | no | — | Accessible caption rendered as a `<caption>` element. It names the table for assistive technology but is visually hidden: the heading above the table already says what it is, and the table draws no title row of its own. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-table`. |
| `density` | `"comfortable"` \| `"condensed"` \| `"spacious"` | no | `"comfortable"` | Vertical padding density for header and body cells. Defaults to `'comfortable'`. |
| `fit` | `boolean` | no | `false` | Fits the table to its container's width so a long value never makes it scroll sideways. The columns share the width equally (a fixed table layout) unless a header cell sets `sizing`: a `sizing="content"` column (a status word, a badge, an identifier, a count) is as wide as its widest value, at most half the table, and does not wrap, and a `sizing="fill"` column (prose) takes the width the content columns leave. A `truncate` cell ends its text with an ellipsis at its column's width with the full text in a tooltip, and any other cell wraps its text. A cut cell's text and the cell clip with a margin (16px on the text, 10px on the cell), so a link or a button inside keeps its touch reach on every side while the text still ends in an ellipsis at its box. Leave it off for a table whose columns should keep their natural widths and scroll when they do not fit. A `fit` table also stacks below `stackBelow`, as a list of flat rows: the `as="th"` cell (or the first cell with text) is the title, a cell with `stack="end"` sits at its inline end, a cell with `stack="status"` starts the second line, and every other cell is a line of its column's header text and its value. A table with a `controls` cell that fills its cell keeps the control layout instead. |
| `framed` | `boolean` | no | `false` | Keeps the table's own frame inside a Card. Inside a Card a table is frameless by default (the card is the frame; a box inside a box reads as clutter); set this to draw the frame anyway. It changes nothing for a table outside a Card. |
| `frameless` | `boolean` | no | `false` | Draw no outline, radius or fill around the table, for a queue or list that sits on the page. Rows keep their hairlines. |
| `labelStackedTitle` | `boolean` | no | `false` | Shows the column label above each stacked card title. |
| `scrollable` | `boolean` | no | `true` | Wraps the table in a `.cinder-table-scroll` box that owns the frame (the border, the radius and the clip) and scrolls sideways when the columns do not fit, with a visible scrollbar and a fade at the inline end. The page never scrolls sideways. Pass `false` for a table that must lay out as a bare `<table>`. When combined with `stickyHeader`, the generated wrapper is the sticky header's scroll container. Set a bounded block size on `scrollContainerProps` when the table should scroll vertically inside that wrapper. |
| `selectable` | `boolean` | no | `false` | Enables the leading selection column on the entire table. When true: - The single `TableRow` inside `TableHeader` renders a leading `<th>` with a select-all checkbox sourced from the header's props. - Every `TableRow` inside `TableBody` renders a leading selection cell. Selection is strictly controlled — the consumer owns all selection state. |
| `sortable` | `boolean` | no | `false` | Set on a `fit` table with a sortable header cell. A stacked `fit` table sorts from one control above its rows, and the server renders that control's row before the header cells it lists, so this prop is how the server knows to keep its place: the first paint already has the row, and hydration fills in its options without moving the rows (COR-2771). DataTable sets it from its columns. A sortable header cell in a `fit` table without it warns in development. |
| `stackBelow` | `string` \| `false` | no | `"640px"` | Width of the table's own container below which a table whose cells hold controls, or a `fit` table, stacks. With controls, each body row becomes a card: the name and its muted detail on the first line, the controls full width at 44px beneath. A `fit` table stacks into flat rows (see `fit`). A table that is neither `fit` nor holds a `controls` cell never stacks; it scrolls. The width is the table's own container's (`.cinder-table-container`, around the scroll box), not the window's, so a table in a narrow column stacks in a wide window. CSS chooses the form, by a size container query, so the server's HTML is already the stacked form on a phone: each body cell carries its column's label (`Table.HeaderCell`'s `label`), and a `fit` table's card marks and table roles are in that HTML too. A simple CSS length such as `'640px'`; the default lengths and `'640px'` are in Cinder's stylesheet, and any other length brings the same rules in a small `<style>` beside the table, keyed to that length, so a page's content security policy must allow inline styles for it. `false` keeps the table layout at every width. A `fit` table that stacks as flat rows (no cell holds a control that fills it) stacks only below `'26rem'` (416px) by default, because flat rows read well in a narrow column; the control layout keeps 640px. |
| `stickyHeader` | `boolean` | no | `false` | When true, the header sticks to the top of the scrolling container. |
| `verticalAlign` | `"top"` \| `"middle"` | no | `"middle"` | Where every body cell's content sits in its row. `middle` centres each cell. `top` puts each cell's first line at the top of the row, so a row whose cells differ in height (a name over its provider, a figure with a note under it) keeps one line a reader can follow across it. A `TableCell`'s own `verticalAlign` overrides it for that cell. Header cells are not affected. |
| `children` | `(opaque)` | yes | — | TableHeader, TableBody, etc. Not expressible in JSON Schema; see the component types for the signature. |
| `scrollContainerProps` | `(opaque)` | no | — | Attributes forwarded to the generated `.cinder-table-scroll` wrapper when `scrollable` is true. The wrapper is focusable by default so keyboard users can scroll read-only wide tables. When the table has a caption, or when `aria-label` or `aria-labelledby` is provided here, the wrapper becomes a named `region`; pass `role` or `tabindex` here to override those defaults. Not expressible in JSON Schema; see the component types for the signature. |
| `sort` | `(opaque)` | no | — | Bound sort state. When the user activates a sortable header, this prop is updated to reflect the new column / direction. Pass `undefined` initially when no column is sorted; the component will never write back `undefined` itself (sort always toggles to a column). Not expressible in JSON Schema; see the component types for the signature. |
| `sortLinks` | `(opaque)` | no | — | Sorts as links. A sortable header cell whose `column` is listed renders a link to its next direction in place of its button, and a `fit` table's stacked form lists the links in place of its select. A link always navigates: it never changes `sort`, which the page passes back. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-table-header-background`
- `--cinder-table-header-font-size`
- `--cinder-table-header-foreground`
- `--cinder-table-header-padding-block`
- `--cinder-table-header-padding-block-condensed`
- `--cinder-table-header-padding-block-spacious`
- `--cinder-table-header-padding-inline`
- `--cinder-table-header-padding-inline-spacious`
- `--cinder-table-header-sorted-foreground`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

- `Table.Header` — the `<thead>` row group; see [`table-header`](../table-header/README.md).
- `Table.HeaderCell` — a sortable `<th>`; see [`table-header-cell`](../table-header-cell/README.md).
- `Table.Body` — the `<tbody>` row group; see [`table-body`](../table-body/README.md).
- `Table.Row` — a `<tr>` with optional selection; see [`table-row`](../table-row/README.md).
- `Table.Cell` — a `<td>` with optional alignment; see [`table-cell`](../table-cell/README.md).

<!-- generated:subcomponents:end -->
