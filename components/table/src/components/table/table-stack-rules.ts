/**
 * The stacked forms of Table, chosen in CSS by the width of the table's own container (COR-2771),
 * so the server's HTML paints the right form before any script runs.
 *
 * A table can stack in two forms:
 * - the control layout, for a table whose cells hold controls: each row a card, its controls on a
 *   line of their own beneath the name;
 * - the card form, for a `fit` table with no control that fills its cell: flat rows in the phone
 *   shape of a stacked list item.
 *
 * Which form a table may take is read from its server HTML (`data-cinder-fit`, and each cell's
 * `data-cinder-controls`), and when is a size container query on `.cinder-table-container`, named
 * `cinder-table`. A container query cannot read a length from a prop, so `table.css` holds the rules
 * for the default lengths (26rem for the card form, 640px for the control layout) and for an
 * explicit `stackBelow="640px"` (DataTable's default), generated from these lists by
 * `scripts/generate-table-stack-css.ts`. Any other `stackBelow` gets the same rules in a `<style>`
 * Table renders beside the table, keyed by that length (`stackStyle`). `table-stack-rules.test.ts`
 * holds `table.css` to this module.
 *
 * Each rule is a selector template and its declarations. In a template `&` is the table that takes
 * the form and `@scroll` the scroll box around such a table.
 */

/** A rule of a stacked form: selector templates, declarations, and an optional media condition. */
type StackRule = {
  readonly selectors: readonly string[];
  readonly declarations: string;
  readonly media?: string;
};

/** A body cell that holds a control that fills its cell. */
const FILL_CONTROL = ".cinder-table__cell[data-cinder-controls='']";
/** A body cell that holds any control. */
const ANY_CONTROL = '.cinder-table__cell[data-cinder-controls]';

/** One line of the card title's optional label. */
const TITLE_LABEL_LINE = 'calc(var(--cinder-text-sm) * var(--cinder-leading-normal))';

function bodyHas(cell: string): string {
  return `:has(> .cinder-table__body > .cinder-table__row > ${cell})`;
}

/**
 * The rules both forms share: the table leaves the table layout, the header leaves the layout but
 * stays in the accessibility tree, and each body row is a card. Declared in this order after the
 * density, selection, alignment and sticky-header rules, so they win at equal specificity.
 */
const STACKED_RULES: readonly StackRule[] = [
  { selectors: ['&'], declarations: 'display: block; position: relative;' },
  { selectors: ['.cinder-table-scroll > &'], declarations: 'flex: 1 1 auto; min-inline-size: 0;' },
  { selectors: ['& > .cinder-table__body'], declarations: 'display: block;' },
  {
    selectors: [
      "& > .cinder-table__header > .cinder-table__row > :is([data-cinder-hide-below], [data-cinder-show-only='stacked'])",
    ],
    declarations: 'display: table-cell;',
  },
  // A table-only cell stays hidden even when its card role otherwise sets its display.
  {
    selectors: ["& > :is(thead, tbody) > tr > [data-cinder-show-only='table']"],
    declarations: 'display: none !important;',
  },
  {
    selectors: ['& > .cinder-table__header'],
    declarations:
      'position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); clip-path: inset(50%); white-space: nowrap; border: 0;',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row'],
    declarations:
      'display: flex; flex-wrap: wrap; align-items: center; column-gap: var(--cinder-space-3); row-gap: var(--cinder-space-2); padding-block: var(--cinder-space-3); padding-inline: var(--cinder-space-3); border-bottom: var(--cinder-border-width) solid var(--cinder-border-muted);',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row:last-child'],
    declarations: 'border-bottom: 0;',
  },
  // A row followed by an `attached` row (cinder#1635) draws no divider between them: the pair
  // shares the divider under its second row.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(+ .cinder-table__row[data-cinder-attached])',
    ],
    declarations: 'border-bottom: 0;',
  },
  // The break between the first line and the controls: a full-width, zero-height flex item that
  // sits between the two groups of cells by `order`.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(> .cinder-table__cell[data-cinder-controls])::before',
    ],
    declarations:
      "content: ''; order: 1; flex-basis: 100%; block-size: 0; margin-block-end: calc(var(--cinder-space-2) * -1);",
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__cell'],
    declarations:
      'display: block; width: auto; min-inline-size: 0; padding: 0; border-bottom: 0; text-align: start; overflow-wrap: break-word;',
  },
  // A column's sizing (COR-2769) belongs to the table layout; a stacked cell wraps like any other.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-sizing]'],
    declarations: 'inline-size: auto; max-inline-size: none; white-space: normal;',
  },
  // A cell's detail (an identifier, a description) is not drawn on a card: line one is the name and
  // its facts (row 40a).
  { selectors: ['& .cinder-table__cell-detail'], declarations: 'display: none;' },
  // The first cell without a control is the name and takes the line; any other is a muted word (a
  // risk, a kind) at the end of it.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell:not([data-cinder-controls])'],
    declarations: 'order: 0; flex: 1 1 0;',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell:not([data-cinder-controls]) ~ .cinder-table__cell:not([data-cinder-controls])',
    ],
    declarations: 'flex: 0 1 auto; text-align: end; color: var(--cinder-text-muted);',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-controls]'],
    declarations:
      'order: 2; display: flex; align-items: center; flex: 1 1 0; min-block-size: 2.75rem; min-inline-size: 0;',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-controls] > *'],
    declarations: 'min-block-size: 2.75rem;',
  },
  // A select, input or button in a card is a touch target too: the control itself is as tall as its
  // row, not just the wrapper around it (row 40a).
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell[data-cinder-controls] :is(.cinder-select, .cinder-input, .cinder-button)',
    ],
    declarations: 'min-block-size: 2.75rem;',
  },
  // A control that keeps its own size: a checkbox or switch, with its column's label after it.
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit']"],
    declarations: 'flex: 0 0 auto; gap: var(--cinder-space-2);',
  },
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit'] > *"],
    declarations: 'box-sizing: content-box; inline-size: auto; min-block-size: 0;',
  },
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit'][data-cinder-stack-label]::before",
    ],
    declarations:
      'content: attr(data-cinder-stack-label); order: 1; font-size: var(--cinder-text-sm); color: var(--cinder-text-default);',
  },
  // A control that fills its cell (a select, an input) names its column before it: the column's
  // header is hidden when the rows stack, and a control with no visible label of its own would be
  // a bare box beside nothing.
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-controls]:not([data-cinder-controls='fit'])[data-cinder-stack-label]::before",
    ],
    declarations:
      'content: attr(data-cinder-stack-label); flex: 0 0 auto; max-inline-size: 40%; margin-inline-end: var(--cinder-space-2); font-size: var(--cinder-text-sm); color: var(--cinder-text-muted);',
  },
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-controls]:not([data-cinder-controls='fit'])[data-cinder-stack-label] > *",
    ],
    declarations: 'flex: 1 1 0; min-inline-size: 0;',
  },
  // A truncating cell's text asks for no width in a sized table's layout (COR-2769); a stacked cell
  // is no column, so its text takes its own width again.
  {
    selectors: ['& .cinder-table__cell-text'],
    declarations: 'inline-size: auto; max-inline-size: 100%;',
  },
  // DataTable's rows that span the table are blocks of their own.
  {
    selectors: [
      '& .cinder-data-table__group-row',
      '& .cinder-data-table__row-message',
      '& .cinder-data-table__footer',
      '& .cinder-data-table__footer > tr',
      '& .cinder-data-table__group-cell',
      '& .cinder-data-table__row-message-cell',
      '& .cinder-data-table__footer-cell',
    ],
    declarations: 'display: block;',
  },
];

/**
 * The card form, declared after the shared rules at the same specificity, so it replaces what they
 * set for the same cells. The rows are not cards inside a box: the scroll box and the table draw no
 * frame, and one hairline divides the rows.
 */
const CARD_RULES: readonly StackRule[] = [
  // The rows start on the content's leading edge (COR-2760): the scroll box reaches one gutter past
  // that edge and pads it back, so its content edge stays on the page's and the row tint, which
  // reaches into that gutter, stays inside the box's clip. `inline-size: auto` lets the negative
  // margin widen the box instead of leaving its trailing edge a gutter short.
  {
    selectors: ['@scroll'],
    declarations:
      'border: 0; border-radius: 0; background: transparent; --_cinder-scroll-fade-color: var(--cinder-surface-canvas); inline-size: auto; max-inline-size: none; padding-inline-start: var(--cinder-space-3); margin-inline-start: calc(var(--cinder-space-3) * -1);',
  },
  {
    selectors: ['@scroll', '&'],
    declarations: `/* @runtime-state */ --_cinder-table-title-label-line: ${TITLE_LABEL_LINE};`,
  },
  // Move the first row into the preceding gap. Extend the top of the scroll box with it so the
  // first row's tint and stretched link still occupy its full padding.
  {
    selectors: ['@scroll'],
    declarations:
      'padding-block-start: var(--cinder-space-3); margin-block-start: calc(-1 * var(--cinder-space-3));',
  },
  {
    selectors: ['@scroll:has(> .cinder-table[data-cinder-label-title])'],
    declarations:
      'padding-block-start: calc(var(--cinder-space-3) + var(--_cinder-table-title-label-line)); margin-block-start: calc(-1 * (var(--cinder-space-3) + var(--_cinder-table-title-label-line)));',
  },
  {
    selectors: ['& > .cinder-table__body:first-of-type > .cinder-table__row:first-child'],
    declarations:
      'margin-block-start: calc(-1 * (var(--cinder-space-3) + var(--_cinder-table-title-label-offset, 0px)));',
  },
  // A row header wins over any provisional title the server marked before it existed.
  {
    selectors: [
      '&[data-cinder-label-title] .cinder-table__body .cinder-table__row:has(> [data-cinder-stack-title][data-cinder-stack-label]):not(:has(> th[data-cinder-stack-title]:not([data-cinder-stack-label])))',
    ],
    declarations:
      '/* @runtime-state */ --_cinder-table-title-label-offset: var(--_cinder-table-title-label-line);',
  },
  // Column headings stay available to assistive technology, but the hidden selection control
  // should never intercept a press or receive focus on a card.
  {
    selectors: ['& > .cinder-table__header'],
    declarations: 'pointer-events: none;',
  },
  {
    selectors: ['& .cinder-table__header-cell--selection'],
    declarations: 'visibility: hidden;',
  },
  // The card form draws no frame, so it draws no page edge either (COR-2697).
  { selectors: ['@scroll::before', '&::after'], declarations: 'content: none;' },
  // DataTable's scroll box holds the sort control above the rows, so it stacks them.
  { selectors: ['.cinder-data-table@scroll'], declarations: 'display: block;' },
  // The table draws no frame here, so it does not clip: the row tint reaches past its start. A row
  // keeps its content on the page's edge unless a frame around the table (a ListDetail's list pane)
  // sets `--_cinder-table-row-inset-start` and `--_cinder-table-row-inset-end`.
  {
    selectors: ['&'],
    declarations:
      'background: transparent; overflow: visible; --_cinder-table-fill: transparent; --_cinder-table-stack-label-size: min(6.5rem, 57%);',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row'],
    declarations:
      'position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 0; row-gap: var(--cinder-space-1); align-items: baseline; padding-block: var(--cinder-space-3); padding-inline: var(--_cinder-table-row-inset-start, 0px) var(--_cinder-table-row-inset-end, var(--cinder-space-2)); border-radius: 0; box-shadow: none; isolation: isolate;',
  },
  // Selection reserves a trailing grid column. Its block size is zero so a short title sets the
  // track height, and the hit area can extend through the row's padding.
  {
    selectors: ['& .cinder-table__body .cinder-table__row:has(> .cinder-table__cell--selection)'],
    declarations:
      'grid-template-columns: minmax(0, 1fr) auto auto auto; padding-inline-end: var(--cinder-space-4);',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row > .cinder-table__cell--selection'],
    declarations:
      'grid-column: 4; grid-row: 1; align-self: start; align-items: center; inline-size: max-content; block-size: 0; margin-inline-start: var(--cinder-space-4); margin-block-start: calc(0.5lh + var(--_cinder-table-title-label-offset, 0px)); font-size: var(--cinder-text-base); position: relative; z-index: 1;',
  },
  {
    selectors: [
      '& .cinder-table__cell--selection .cinder-checkbox-field',
      '& .cinder-table__cell--selection .cinder-checkbox-row',
    ],
    declarations: 'display: flex;',
  },
  // Table and DataTable both draw a Checkbox, whose row already pads its press area out to the hit
  // size and forwards a press to the input. The wrapper paints nothing over that row: an overlay
  // here would take the press and forward it nowhere.
  {
    selectors: ['& .cinder-table__cell--selection .cinder-table__selection-hit'],
    declarations: 'display: flex; position: relative;',
  },
  {
    selectors: ['& .cinder-table__selection-hit > .cinder-table__selection-checkbox'],
    declarations: 'margin: 0;',
  },
  // No break line: there is no control line to separate.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(> .cinder-table__cell[data-cinder-controls])::before',
    ],
    declarations: 'content: none;',
  },
  // Every cell is a line across the row, in the order it is written; the parts below move to theirs.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell'],
    declarations:
      'grid-column: 1 / -1; display: flex; column-gap: var(--cinder-space-3); overflow: visible; font-size: var(--cinder-text-sm); color: var(--cinder-text-default); text-align: start;',
  },
  // The control layout puts a cell with no control first by `order`; a field follows the prose.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell:not([data-cinder-controls])'],
    declarations: 'order: 3;',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell:not([data-cinder-controls]) ~ .cinder-table__cell:not([data-cinder-controls])',
    ],
    declarations: 'flex: 0 1 auto; text-align: start;',
  },
  // A field's value is in the default ink and only its label is muted: the control layout's muted
  // trailing word does not carry over to a card's fields. A placed part (`stack`) keeps its own
  // colour, which this selector would outrank.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell:not([data-cinder-controls]) ~ .cinder-table__cell:not([data-cinder-controls], [data-cinder-stack])',
    ],
    declarations: 'color: var(--cinder-text-default);',
  },
  // When a field no longer fits beside its label, give the value the whole next line.
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-stack-label]:not([data-cinder-stack-title], [data-cinder-controls], [data-cinder-stack='end'], [data-cinder-stack='status'], [data-cinder-stack='plain'])",
    ],
    declarations: 'flex-wrap: wrap;',
  },
  // Share a stable label width across rows. The percentage cap leaves room for the value when
  // text is enlarged, and a long value wraps without taking width away from its label.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-stack-label]::before'],
    declarations:
      'content: attr(data-cinder-stack-label); flex: 0 0 var(--_cinder-table-stack-label-size); min-inline-size: 0; overflow-wrap: break-word; color: var(--cinder-text-muted); font-weight: var(--cinder-font-normal);',
  },
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-stack-label]:not([data-cinder-stack-title], [data-cinder-controls], [data-cinder-stack='end'], [data-cinder-stack='status'], [data-cinder-stack='plain']):has(a[href], button, input, select, textarea, [role='button'], [role='link'])",
    ],
    declarations: 'min-block-size: var(--cinder-touch-target-min); align-items: center;',
    media: '(pointer: coarse)',
  },
  // A field's value shares the line with its label and wraps inside its own column, even when its
  // desktop presentation keeps one line.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell > *'],
    declarations: 'min-inline-size: 0; white-space: normal;',
  },
  // An explicitly truncating value fills what its label leaves, then keeps its one-line ellipsis
  // and keyboard tooltip. Unmarked values above still wrap as the full card value.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell[data-cinder-truncate] > .cinder-table__cell-text',
    ],
    declarations: 'flex: 1 1 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
  },
  // Hide an empty cell and its label on first paint. Conditional content can leave only comments,
  // or an empty text wrapper if the controls column is sized to its content.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__cell[data-cinder-stack-empty]',
      '& .cinder-table__body .cinder-table__cell:empty:not([data-cinder-stack-title])',
      "& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit']:has(> .cinder-table__cell-text:only-child:empty)",
    ],
    declarations: 'display: none;',
  },
  // The title: line one, at the leading edge.
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-stack-title]'],
    declarations:
      'grid-column: 1; grid-row: 1; order: 0; display: block; min-inline-size: 0; font-size: var(--cinder-text-base); font-weight: var(--cinder-font-semibold); overflow-wrap: break-word;',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__cell[data-cinder-stack-title]::before'],
    declarations: 'content: none;',
  },
  {
    selectors: [
      '&[data-cinder-label-title] .cinder-table__body .cinder-table__cell[data-cinder-stack-title][data-cinder-stack-label]::before',
    ],
    declarations:
      'content: attr(data-cinder-stack-label); display: block; font-family: var(--cinder-font-sans); font-size: var(--cinder-text-sm); line-height: var(--_cinder-table-title-label-line); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--cinder-font-normal); color: var(--cinder-text-muted);',
  },
  // The title's detail (an identifier) is one muted line under it; any other cell's stays hidden.
  {
    selectors: ['& .cinder-table__cell[data-cinder-stack-title] .cinder-table__cell-detail'],
    declarations:
      'display: block; overflow: hidden; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-normal); text-overflow: ellipsis; white-space: nowrap;',
  },
  // A plain cell before the row header claims the title as it is created, before the header exists,
  // so the server's HTML can mark both. The row header is the title: the plain cell is drawn as a
  // labelled field, as it is once script drops its mark.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(> th[data-cinder-stack-title]) > td.cinder-table__cell[data-cinder-stack-title]',
    ],
    declarations:
      'grid-column: 1 / -1; grid-row: auto; order: 3; display: flex; font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-normal);',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(> th[data-cinder-stack-title]) > td.cinder-table__cell[data-cinder-stack-title][data-cinder-stack-label]::before',
    ],
    declarations:
      'content: attr(data-cinder-stack-label); display: inline; line-height: inherit; white-space: normal; overflow: visible;',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(> th[data-cinder-stack-title]) > td.cinder-table__cell[data-cinder-stack-title][data-cinder-stack-label]',
    ],
    declarations: 'min-block-size: var(--cinder-touch-target-min); align-items: center;',
    media: '(pointer: coarse)',
  },
  {
    selectors: [
      '& .cinder-table__row:has(> th[data-cinder-stack-title]) > td[data-cinder-stack-title] .cinder-table__cell-detail',
    ],
    declarations: 'display: none;',
  },
  {
    selectors: [
      '& .cinder-table__row:has(> th[data-cinder-stack-title]) > td[data-cinder-stack-title] a::after',
    ],
    declarations: 'content: none;',
  },
  // The end value: line one, at the inline end, on the title's baseline.
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-stack='end']"],
    declarations:
      'grid-column: 2; grid-row: 1; order: 0; display: block; margin-inline-start: var(--cinder-space-3); color: var(--cinder-text-subtle); font-size: var(--cinder-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap;',
  },
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-stack='end']::before",
      "& .cinder-table__body .cinder-table__cell[data-cinder-stack='status']::before",
      "& .cinder-table__body .cinder-table__cell[data-cinder-stack='plain']::before",
    ],
    declarations: 'content: none;',
  },
  // The status: starts line two, and its word is never cut.
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-stack='status']"],
    declarations: 'grid-column: 1 / 3; grid-row: 2; order: 0; display: block; white-space: nowrap;',
  },
  // Prose is a muted line with no label.
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-stack='plain']"],
    declarations: 'order: 1; display: block; color: var(--cinder-text-muted);',
  },
  // A control that keeps its size: the trailing edge, across lines one and two, with a 44px hit area.
  {
    selectors: ["& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit']"],
    declarations:
      'grid-column: 3; grid-row: 1 / span 2; order: 0; align-self: center; justify-content: center; min-block-size: 2.75rem; min-inline-size: 2.75rem; margin-inline-start: var(--cinder-space-3); position: relative; z-index: 1;',
  },
  {
    selectors: [
      "& .cinder-table__body .cinder-table__cell[data-cinder-controls='fit'][data-cinder-stack-label]::before",
    ],
    declarations: 'content: none;',
  },
  // A linked title makes the whole row the link: its pseudo-element stretches over the row, above
  // the text and below the controls, and the row's tint wears the focus ring.
  {
    selectors: ['& .cinder-table__cell[data-cinder-stack-title] a::after'],
    declarations: "content: ''; position: absolute; inset: 0;",
  },
  {
    selectors: ['& .cinder-table__cell[data-cinder-stack-title] a:focus-visible'],
    declarations: 'outline: none; box-shadow: none;',
  },
  // The row wears the ring, so the title needs no room for one and its box keeps the text's edge.
  {
    selectors: ['& .cinder-table__cell-title'],
    declarations: 'padding: 0; margin: 0;',
  },
  // The card tint (COR-2760): a card row sits on the content's edge, so its hover, open and current
  // tint and its focus ring are drawn on the row's `::after`, which reaches one gutter past the
  // row's start, behind the row's text (the row isolates). The row itself paints nothing.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row',
      '& .cinder-table__body .cinder-table__row:is(:hover, [data-cinder-open], [data-cinder-current], [data-cinder-selected])',
    ],
    declarations: 'background: transparent;',
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row::after'],
    declarations:
      "content: ''; position: absolute; inset-block: 0; inset-inline: 0; margin-inline-start: calc(var(--cinder-space-3) * -1); z-index: -1; border-radius: var(--cinder-radius-control); transition: background var(--cinder-duration-fast) var(--cinder-ease-standard);",
  },
  {
    selectors: ['& .cinder-table__body .cinder-table__row:hover::after'],
    declarations: 'background: var(--_cinder-table-row-hover);',
    media: '(hover: hover)',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected])::after',
    ],
    declarations: 'background: color-mix(in oklch, var(--cinder-accent-solid), transparent 82%);',
  },
  // An `attached` row and the row before it read as one (cinder#1635): hovering either tints both,
  // except an open or current row, which keeps its own tint and lends it to its attached row.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:not([data-cinder-open], [data-cinder-current], [data-cinder-selected]):has(+ .cinder-table__row[data-cinder-attached]:hover)::after',
      '& .cinder-table__body .cinder-table__row:hover:not([data-cinder-open], [data-cinder-current], [data-cinder-selected]) + .cinder-table__row[data-cinder-attached]::after',
    ],
    declarations: 'background: var(--_cinder-table-row-hover);',
    media: '(hover: hover)',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected]) + .cinder-table__row[data-cinder-attached]::after',
    ],
    declarations: 'background: color-mix(in oklch, var(--cinder-accent-solid), transparent 82%);',
  },
  // Inset, inside the tint's shape: the scroll box clips at the tint's edges.
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:has(.cinder-table__cell[data-cinder-stack-title] a:focus-visible)::after',
    ],
    declarations:
      'outline: var(--cinder-ring-width) solid transparent; box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected])',
    ],
    declarations: 'outline: none;',
    media: '(forced-colors: active)',
  },
  {
    selectors: [
      '& .cinder-table__body .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected])::after',
    ],
    declarations: 'outline: 1px solid Highlight; outline-offset: -1px;',
    media: '(forced-colors: active)',
  },
  // A group's label shares the card rows' leading edge: none unless a frame around the table (a
  // ListDetail's list pane) insets the rows, not the 16px a framed table's first cell takes
  // (data-table.css), nor the cell's own 12px.
  {
    selectors: ['& .cinder-data-table__group-cell'],
    declarations: 'padding-inline: var(--_cinder-table-row-inset-start, 0px) 0;',
  },
];

/** Which `stackBelow` a set of rules answers: the default (none set) or one length. */
type StackScope = { kind: 'default' } | { kind: 'length'; length: string };

function scopeAttribute(scope: StackScope): string {
  return scope.kind === 'default'
    ? ':not([data-cinder-stack-below])'
    : `[data-cinder-stack-below="${scope.length}"]`;
}

/**
 * Which form a table may take, written on the table by script once it is mounted
 * (`keepStackFormCurrent`, COR-2907). A table's own `:has()` makes the browser re-ask every `:has()` of
 * the table, and restyle everything under it, whenever a cell is added to it (about 500 ms for the
 * 150 rows of a Temporal UI event log), so the rules read this attribute instead. The server's
 * HTML has none, so until script runs, and for a page that never runs any, each rule falls back to
 * the `:has()` that says the same thing. The fallback sits in `:where()` so a rule's specificity is
 * what the `:has()` alone gave it.
 */
const STACK_FORM_ATTRIBUTE = 'data-cinder-stack-form';
const UNREAD = `:where(:not([${STACK_FORM_ATTRIBUTE}]))`;

/** The tables that take the card form: `fit`, with no control that fills its cell. */
function cardTable(scope: StackScope): string {
  return `.cinder-table[data-cinder-fit]${scopeAttribute(scope)}:is([${STACK_FORM_ATTRIBUTE}='card'], ${UNREAD}:not(${bodyHas(FILL_CONTROL)}))`;
}

/** The scroll box around a table that takes the card form (`:has` cannot nest, so two of them). */
function cardScroll(scope: StackScope): string {
  return `.cinder-table-scroll:has(> .cinder-table[data-cinder-fit]${scopeAttribute(scope)}):not(:has(> .cinder-table > .cinder-table__body > .cinder-table__row > ${FILL_CONTROL}))`;
}

/**
 * The sort control's row above a table that takes the card form. The row comes before the table, in
 * its scroll box or beside it (DataTable's own box), so it reads the table through a later
 * sibling; `:has` cannot nest, so eligibility is two of them, as for `cardScroll`.
 */
function cardSortRow(scope: StackScope, labelTitle = false): string {
  const title = labelTitle ? '[data-cinder-label-title]' : '';
  const fitTable = `.cinder-table[data-cinder-fit]${scopeAttribute(scope)}${title}`;
  const fill = `.cinder-table > .cinder-table__body > .cinder-table__row > ${FILL_CONTROL}`;
  return `.cinder-table__stack-sort:is(:has(~ .cinder-table-scroll > ${fitTable}), :has(~ ${fitTable})):not(:has(~ .cinder-table-scroll > ${fill}), :has(~ ${fill}))`;
}

/** The tables that take the control layout: a filling control in a `fit` table, any control otherwise. */
function controlTable(scope: StackScope): string {
  // Both built-in control layouts stack at the same width. Each branch of :is()
  // has the specificity of the single attribute selector it replaces.
  const attribute =
    scope.kind === 'default'
      ? `:is(${scopeAttribute(scope)}, ${scopeAttribute({ kind: 'length', length: CONTROL_STACK_BELOW })})`
      : scopeAttribute(scope);
  return `.cinder-table${attribute}:is([${STACK_FORM_ATTRIBUTE}='control'], ${UNREAD}:is([data-cinder-fit]${bodyHas(FILL_CONTROL)}, :not([data-cinder-fit])${bodyHas(ANY_CONTROL)}))`;
}

function expand(rules: readonly StackRule[], table: string, scroll: string): string[] {
  return rules.map((rule) => {
    const selector = rule.selectors
      .map((template) => template.replaceAll('@scroll', scroll).replaceAll('&', table))
      .join(', ');
    const text = `${selector} { ${rule.declarations} }`;
    return rule.media === undefined ? text : `@media ${rule.media} { ${text} }`;
  });
}

/**
 * The container query for widths below `length`, written without `<`, which server rendering
 * escapes in a `<style>` element's text.
 */
function belowQuery(length: string): string {
  return `@container cinder-table not (min-width: ${length})`;
}

function block(length: string, rules: readonly string[]): string {
  return `${belowQuery(length)} { ${rules.join(' ')} }`;
}

/** The default lengths, as `table.css` and Table's documentation give them. */
const CARD_STACK_BELOW = '26rem';
const CONTROL_STACK_BELOW = '640px';

function cardRules(scope: StackScope): string {
  const card = cardTable(scope);
  return block(scope.kind === 'default' ? CARD_STACK_BELOW : scope.length, [
    ...expand(STACKED_RULES, card, cardScroll(scope)),
    ...expand(CARD_RULES, card, cardScroll(scope)),
    // The sort control, in every sortable `fit` table's HTML, is drawn only in the card form.
    `${cardSortRow(scope)} { display: flex; }`,
    `${cardSortRow(scope)} > .cinder-table__stack-sort-hit { position: relative; z-index: 1; }`,
    // The lifted row can meet the sort picker's padding. Leave room for the extra label line
    // and keep that padding's hit area above the row link.
    `${cardSortRow(scope, true)} { padding-block-end: calc(var(--cinder-space-2) + ${TITLE_LABEL_LINE}); }`,
  ]);
}

/** Whether `table.css` already holds the rules for `stackBelow`, so no `<style>` is needed. */
export function stylesheetCoversLength(length: string): boolean {
  return length === CONTROL_STACK_BELOW;
}

/**
 * The stacking rules for tables whose `stackBelow` is `length`, a length `readViewportBreakpoint`
 * has validated, in Cinder's component layer so they cascade as `table.css` does. With no length,
 * emit all built-in rules for table.css. The card form needs two distinct breakpoints.
 */
export function stackStyle(length?: string): string {
  const scope: StackScope = length === undefined ? { kind: 'default' } : { kind: 'length', length };
  const rules = [
    block(length ?? CONTROL_STACK_BELOW, expand(STACKED_RULES, controlTable(scope), '')),
    cardRules(scope),
  ];
  if (scope.kind === 'default')
    rules.push(cardRules({ kind: 'length', length: CONTROL_STACK_BELOW }));
  return `@layer cinder.components { ${rules.join(' ')} }`;
}
