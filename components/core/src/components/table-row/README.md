# TableRow

`tr` wrapper that groups a set of cells into a single table row.

## Usage

`TableRow` is a compose-only leaf of [`Table`](../table/README.md). The idiomatic API is `Table.Row`, reached through the parent namespace — see the [table README](../table/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

Set `current` to mark the row associated with an open review or detail pane. The row keeps an 18% tint of `--cinder-accent-solid` at rest and on hover, including in stacked cards.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `attached` | `boolean` | no | `false` | Attaches this body row to the row before it, for a row that belongs to it, such as a full-width note about it (a Callout in a cell that spans every column). No divider falls between the two, so the divider under this row is the pair's. Hovering either row tints both, and the row before's open or current tint covers this row too. In a selectable table an attached row takes no selection props and draws an empty selection cell: the row before it is the one selected. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-table__row`. |
| `current` | `boolean` | no | — | Marks the current row. The consumer is responsible for marking only one row current per table. |
| `selected` | `boolean` | no | — | Whether the row's selection checkbox is checked. Required in selectable tables alongside `onSelectedChange` and `selectionLabel`. |
| `selectionDisabled` | `boolean` | no | — | When true, renders a disabled selection checkbox for this row, preventing selection while keeping the alignment cell. |
| `selectionLabel` | `string` | no | — | Accessible name for the disabled selection checkbox. Provide a localised string to override the English default ("Selection not allowed for this row"). The library cannot localise on the consumer's behalf, so this is the seam for non-English applications or custom phrasing. |
| `children` | `(opaque)` | yes | — | Cell children (TableCell or TableHeaderCell). Not expressible in JSON Schema; see the component types for the signature. |
| `onSelectedChange` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
