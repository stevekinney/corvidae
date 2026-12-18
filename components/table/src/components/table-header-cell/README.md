# TableHeaderCell

th cell within a table header row, supporting sort indicators and column labels.

## Usage

`TableHeaderCell` is a compose-only leaf of [`Table`](../table/README.md). The idiomatic API is `Table.HeaderCell`, reached through the parent namespace — see the [table README](../table/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

Set `hideBelow` to hide a column below its table container's width threshold in table form. Set `showOnly` to limit it to the table or stacked form. A stacked field takes its label from the header, and Table stacks at its usual breakpoint.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"left"` \| `"center"` \| `"right"` | no | `"left"` | Horizontal alignment for the header cell content. Left out, the header takes the alignment its column's body cells declare (`Table.Cell align="right"`), so a numeric heading sits over its numbers; with none declared it is `'left'`. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-table__header-cell`. |
| `column` | `string` | no | — | Column key. Required when `sortable=true` so the parent Table can track which column the user activated. |
| `hideBelow` | `"sm"` \| `"md"` \| `"lg"` | no | — | Hide the column in the table form below its container's width threshold. Use `sm` for 40rem, `md` for 56rem and `lg` for 72rem. The field remains in stacked rows. |
| `label` | `string` | yes | — | The column's name as text, printed beside each value while the table is stacked. It is in the server's HTML, so the first paint of a stacked table already carries every label (COR-2771). Usually the header's own text; `''` for a column with no name (a selection column). Required: a header cell cannot tell whether its table can stack, and a table may gain `fit` later. |
| `scope` | `"col"` \| `"colgroup"` | no | `"col"` | When set, hint to assistive tech that the column groups multiple rows. |
| `showOnly` | `"table"` \| `"stacked"` | no | — | Show the column only in the named form. A stacked-only field uses this header's label. Leave unset to show the column in both forms. The table stacks at its usual breakpoint. |
| `sizing` | `"content"` \| `"fill"` | no | — | How this column takes its width in a `fit` table. `'content'` is for a short value (a status word, a badge, an identifier, a count): the column is as wide as its widest header or cell, never wider than half the table (28rem for a table drawn with `scrollable={false}`, which has no scroll box to measure), and its cells do not wrap; a longer value ends in an ellipsis with the whole value in a tooltip. `'fill'` is for prose: the column takes the width the `content` columns leave and wraps, its text running the full width of the column. Left out, a column shares the width equally with the others, as every column of a `fit` table with no `sizing` does. It has no effect outside a `fit` table, or while the table is stacked. |
| `sortable` | `boolean` | no | `false` | When true, render a button inside the `<th>` and dispatch sort intents to the parent Table. The cell's `aria-sort` reflects the current sort direction (`ascending`, `descending`, or `none`). |
| `actions` | `(opaque)` | no | — | Optional controls rendered beside, but outside, the sortable button. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | yes | — | Cell content (column label). Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
