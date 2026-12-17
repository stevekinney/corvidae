import type { Snippet } from 'svelte';
import type { HTMLTdAttributes } from 'svelte/elements';

import type { TableVerticalAlign } from '../table/table.types.ts';

export type TableCellProps = Omit<HTMLTdAttributes, 'class' | 'align' | 'scope'> & {
  /**
   * Keeps the cell's text on one line and ends it with an ellipsis. The full
   * text is a tooltip on hover and focus, and the text takes focus only while
   * it is actually cut (a link inside it takes the stop instead), so a keyboard
   * or touch user reaches it and a value that fits adds no tab stop. The text may grow to a maximum
   * inline size and no further, so one very long value (a storage key, a hash,
   * a URL) cannot widen the table. Set it on every cell in the column.
   * Unless you pass `title`, the tooltip is read from the rendered text.
   * @default false
   */
  truncate?: boolean;
  /**
   * Marks a cell that holds a form control (a select, an input, a button). The control fills the
   * cell, so every control in the column shares the one width the column has, and the cell keeps a
   * minimum width so the control stays usable. Set it on every cell in the column. `'fit'` is for a
   * control that keeps its own size, such as a checkbox or a switch: the cell does not stretch it or
   * set a minimum width.
   *
   * A table that is not `fit` stacks its rows on a narrow container only while a cell has this
   * set. When it stacks, the control cells move to a line of their own under the other cells, each
   * at least 44px tall, and a `'fit'` cell shows its column's header text beside the control. On a
   * `fit` table whose controls are all `'fit'`, the control sits at the trailing edge of the row
   * and takes its own accessible name; a control that fills its cell keeps the line of its own.
   * @default false
   */
  controls?: boolean | 'fit';
  /**
   * Secondary content that follows `children` in the same cell: an identifier, a description, a
   * note. It reads as part of the cell until the table stacks its rows. A table with controls
   * drops it from its cards, so the first line carries the name and its one-word facts only. A
   * `fit` table's title cell keeps it as one muted line under the title, cut with an ellipsis, and
   * drops it from every other cell. It is not a place for anything the reader needs on a phone
   * beyond an identifier. Give it block content, so it sits under the name at every width.
   */
  detail?: Snippet;
  /**
   * The part this cell plays on a `fit` table's stacked row, below `stackBelow`:
   *
   * - `'end'`: a short value at the inline end of the title line (a time, a count).
   * - `'status'`: a status that starts the second line, never cut.
   * - `'plain'`: prose under the title, with no label.
   *
   * A cell with no `stack` is a line of its column's header text and its value. The title is the
   * `as="th"` cell. It has no effect at other widths or on a table that is not `fit`.
   */
  stack?: 'end' | 'status' | 'plain';
  /**
   * In a `fit` table the `as="th"` row header holds to two lines and ends with an ellipsis, with
   * its whole text in a tooltip while it is cut. Set `false` for a row header that holds controls
   * or lines of its own (a copy button, a second line of metadata), which a clamp would clip.
   * @default true
   */
  clamp?: boolean;
  /**
   * Visual alignment for numeric columns. A header cell in the same column that sets no `align`
   * takes this one, so a right-aligned figure never sits under a left-aligned heading.
   * @default "left"
   */
  align?: 'left' | 'center' | 'right';
  /**
   * Where this cell's content sits in its row: `top` puts its first line at the top of the row,
   * `middle` centres it. Omit it to follow the table's `verticalAlign`, which defaults to `middle`.
   */
  verticalAlign?: TableVerticalAlign;
  /**
   * When `'th'`, renders a `<th scope="row">` instead of `<td>`, marking this
   * cell as the row-header identifier for assistive technology. The component
   * sets `scope="row"` itself (so `scope` is not part of the prop surface).
   * Defaults to `'td'` so existing consumers are unaffected.
   *
   * The attribute surface is `HTMLTdAttributes` for both modes — `<td>` and
   * `<th>` share `HTMLTableCellElement`, so `colspan`, `rowspan`, `headers`, and
   * `abbr` are all forwarded regardless of `as`. Only `scope` is removed from the
   * prop surface, because the component owns it (`scope="row"` when `as='th'`).
   * @default "td"
   */
  as?: 'td' | 'th';
  /** Renders the cell and its text links at regular weight in the table form. Stacked card titles stay semibold. */
  weight?: 'regular';
  /** Additional class names merged with `.cinder-table__cell`. */
  class?: string;
  /**
   * Cell content. Optional so that empty `<td>` cells (used in spanning
   * table layouts) are a valid, non-throwing state. When omitted the cell
   * renders empty, which is valid HTML for a `<td>`.
   *
   * **Note for TypeScript consumers:** the Snippet type is never called externally
   * by consuming code — Svelte's compiler handles invocation internally. Making
   * this optional is therefore safe as an API change: no external caller calls
   * `props.children()` on a Svelte component's props.
   */
  children?: Snippet;
};
