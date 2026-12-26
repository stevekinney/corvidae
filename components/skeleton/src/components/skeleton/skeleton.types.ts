import type { Snippet } from 'svelte';

/**
 * Shape of a multi-line skeleton group: `'row'` stacks `lines` bars on the surrounding surface,
 * `'card'` draws them inside a bordered card beneath a heading bar, and `'list'` draws `rows`
 * rows of a status-first list (a status column, two text bars and a time bar) in a bordered
 * surface, the shape of a list of stacked list items, `'grouped'` draws `rows` rows of a grouped
 * list (two text bars, and a button block when `action` is set) on the one rounded surface a
 * grouped list draws, and `'form'` draws `rows` fields, each a short label bar above a full-width
 * control bar, and `'table'` draws a Table with a bar in each data cell.
 */
export type SkeletonVariant = 'row' | 'card' | 'list' | 'grouped' | 'form' | 'table';

/**
 * What stands in for a list row's status in the reserved status column: a short `'bar'` for a
 * status word ("Running"), or a small `'dot'` for a list whose rows lead with a status dot.
 */
export type SkeletonStatusMarker = 'bar' | 'dot';

/** Props for the Skeleton component. */
export type SkeletonProps = {
  /** CSS width value applied as an inline style on the skeleton block (e.g. `'200px'`, `'100%'`). */
  width?: string;
  /** CSS height value applied as an inline style on the skeleton block (e.g. `'1rem'`, `'48px'`). */
  height?: string;
  /**
   * Content sized under a single bar. The content is hidden and inert, and measures the bar
   * within the available width. Explicit `width` and `height` override the measured dimensions.
   */
  holds?: Snippet;
  /** CSS border-radius value applied as an inline style, overriding the default pill shape (e.g. `'4px'`, `'50%'`). */
  radius?: string;
  /** Additional class merged onto the root element: `.cinder-skeleton` for a single block, or `.cinder-skeleton-group` when `lines`, `variant`, or `stillLoadingAfter` render a group. */
  class?: string;
  /**
   * Number of text bars to stack. More than one renders a group, and the last bar is shorter
   * unless `width` is set. Clamped to between 1 and 20.
   * @default 1
   */
  lines?: number;
  /**
   * Shape of the group. `'row'` stacks the bars directly; `'card'` wraps a heading bar and the
   * `lines` bars in a bordered card; `'list'` draws `rows` status-first list rows; `'grouped'`
   * draws `rows` grouped-list rows; `'form'` draws `rows` fields, a label bar over a control bar
   * each; `'table'` draws `rows` rows using Table's wide and stacked layouts.
   * @default 'row'
   */
  variant?: SkeletonVariant;
  /**
   * Number of fields to draw when `variant` is `'form'`, of list rows when it is `'list'`, and of
   * grouped-list rows when it is `'grouped'`, or of table rows when it is `'table'`. A list row keeps the 8rem status
   * column reserved, then shows two text bars and a time bar, with no leading circle, so
   * nothing shifts when data arrives. Clamped to between 1 and 20. Ignored by other variants.
   * @default 3
   */
  rows?: number;
  /**
   * Table column labels and alignment, in display order. The first column is the stacked row's title.
   * @schemaObject
   */
  columns?: { label: string; align?: 'start' | 'end' }[];
  /**
   * Reserve Table's leading selection column when `variant` is `'table'`.
   * @default false
   */
  selectable?: boolean;
  /**
   * Draw a block the size of a small button at the end of each row when `variant` is `'grouped'`,
   * for a grouped list whose rows end in text actions. In a row narrower than 26rem, as on a phone,
   * the block drops under the text at its own width, starting at the text's leading edge, where the
   * real buttons go. Ignored by other variants.
   * @default false
   */
  action?: boolean;
  /**
   * Draw a leading block in each row when `variant` is `'grouped'`, in a grouped-list row's own
   * leading slot, so the bars start where the row's text starts, for a list whose rows lead with a
   * glyph or a picture. `leadingKind` sizes it. Ignored by other variants.
   * @default false
   */
  leading?: boolean;
  /**
   * With `leading`, what the list's rows lead with, as `GroupedListItem`'s `leadingKind`: a 16px
   * glyph (`'icon'`), a 40px avatar, a 56px picture (`'media'`) or a 20px checkbox or radio
   * (`'control'`).
   * @default 'icon'
   */
  leadingKind?: 'icon' | 'avatar' | 'media' | 'control';
  /**
   * Draw a short bar at the inline end of each row's title line when `variant` is `'grouped'`,
   * standing for a trailing value such as a time. It is the height of small text and stays on the
   * title's line at every width, unlike `action`'s button block. Ignored by other variants.
   * @default false
   */
  trailing?: boolean;
  /**
   * With `false` and `variant` `'grouped'`, draw no line between rows, as a `GroupedList` set to
   * `divided={false}` does.
   * @default true
   */
  divided?: boolean;
  /**
   * With `false` and `variant` `'grouped'`, draw no edge around the rows and take the
   * `--cinder-surface-inset` tint, as a `GroupedList` set to `edged={false}` does. Forced colors
   * still draws a border. Ignored by other variants.
   * @default true
   */
  edged?: boolean;
  /**
   * Draw each row as a `GroupedListItem`'s time-led row when `variant` is `'grouped'`: a window bar
   * over a caption bar in the lead column, then the name, trailing (with `trailing`) and subtitle
   * bars, in the real row's own layout. `chevronColumn` keeps a linked row's chevron column and
   * `leading` draws the leading slot; `action` draws no button, and only tells a `widest` row where
   * to stack.
   * @default false
   */
  timed?: boolean;
  /**
   * With `timed`, size the placeholder's time column as a `GroupedList` with the same
   * `timeColumn` does. `widest` draws it as wide as its bars and at least
   * `--cinder-grouped-list-item-time-column-min-width`, so set that minimum to the list's.
   * @default 'fixed'
   */
  timeColumn?: 'fixed' | 'widest';
  /**
   * With `trailing`, end the trailing bar before a grouped-list row's chevron column (the 16px
   * chevron and its gap), so the bar ends where the trailing value of a row that draws a chevron,
   * or keeps its column with `GroupedListItem`'s `chevronColumn`, ends. Ignored without
   * `trailing` and by other variants.
   * @default false
   */
  chevronColumn?: boolean;
  /**
   * What fills the status column of each row when `variant` is `'list'`. `'bar'` is a short bar
   * where the status word reads; `'dot'` is a small circle where the status dot sits. The column
   * keeps its width either way, so nothing shifts when data arrives. Ignored by other variants.
   * @default 'bar'
   */
  statusMarker?: SkeletonStatusMarker;
  /**
   * Keep the 8rem status column that every status-first list shares when `variant` is `'list'`.
   * Turn it off for a list whose rows do not lead with a status word, such as a card of problems
   * with a glyph and an action: the marker then sits right before the text, so the placeholder
   * matches the row it stands for. Ignored by other variants.
   * @default true
   */
  statusColumn?: boolean;
  /**
   * Draw the list's own border and rounded corners when `variant` is `'list'`. A placeholder draws
   * a frame only when the list it stands for does, so the default is none: a status-first list sits
   * flat on its page, and a frame that vanished when the rows arrived would be a jump. Turn it on
   * for a list that draws its own frame. Ignored by other variants.
   * @default false
   */
  framed?: boolean;
  /**
   * Draw a third bar under each row's two lines when `variant` is `'list'`, for a list whose rows
   * carry a `detail` line (a phone's Schedules rows say why a schedule will not run and what
   * happened last). Without it a row of three lines would load at half as much again as its
   * placeholder. Ignored by other variants.
   * @default false
   */
  detailLine?: boolean;
  /**
   * Draw a ruled day heading with one bar above the rows when `variant` is `'list'`,
   * the placeholder for a list that groups its rows by day. Ignored by other variants.
   * @default false
   */
  dayBand?: boolean;
  /**
   * The text of the day heading when the page knows which day it will list ("Today, Monday, Nov
   * 2"). The placeholder draws it in DataList’s group-label type in place of the bar. Setting it
   * draws the heading without `dayBand`. Ignored by variants other than `'list'`.
   */
  dayBandLabel?: string | undefined;
  /**
   * The text at the end of the day band, such as the zone its times are in ("Central time"). It is
   * drawn only with `dayBandLabel`.
   */
  dayBandDetail?: string | undefined;
  /**
   * Accessible name of the loading region, announced politely once the placeholder appears
   * (for example `'Loading agents'`). The placeholder bars stay hidden from assistive
   * technology and no spinner is drawn. Applies to the grouped variants; omit it when the
   * surrounding region already says what is loading. The table variant defaults to `'Loading table'`.
   */
  label?: string;
  /**
   * Milliseconds to wait after mounting before anything renders. A load that finishes inside
   * the delay never flashes a placeholder. Use `300` for the Cinder loading rule.
   * @default 0
   */
  delay?: number;
  /**
   * Milliseconds after mounting at which a "Still loading" status replaces silence, with a
   * Cancel button when `onCancel` is set. Counted from mount, not from the end of `delay`.
   * Use `10000` for the Cinder loading rule. Omit to never show the status.
   */
  stillLoadingAfter?: number;
  /** Called when the Cancel button in the "Still loading" status is pressed. The button renders only when this is set. */
  onCancel?: () => void;
  /**
   * Text of the "Still loading" status. Pages replace the default with their own noun, for
   * example `'Still loading runs. This is taking longer than usual.'`.
   * @default 'Still loading. This is taking longer than usual.'
   */
  stillLoadingLabel?: string;
  /**
   * Label of the Cancel button in the "Still loading" status.
   * @default 'Cancel'
   */
  cancelLabel?: string;
  /**
   * For a single block inside a page's own placeholder (the `children` of a Skeleton with
   * `stillLoadingAfter`): the group's "Still loading" line takes this block's place when it
   * appears, in a box as tall as the block, instead of being drawn above the page. Mark the first
   * placeholder of the page, so nothing moves when the line appears or when the data arrives.
   * Without a group that shows the line, the block is drawn as usual.
   * @default false
   */
  holdsStatusLine?: boolean;
  /**
   * The page's own placeholder, drawn instead of the bars, for a loading state whose shape is a
   * whole page (real labels and headings with placeholder values and rows). The group still owns
   * the timing: nothing is drawn until `delay` has passed, and the "Still loading" status leads
   * the content, above it, after `stillLoadingAfter`, or takes the place of the block marked
   * `holdsStatusLine`. The group is marked busy while it shows and adds no gap between blocks.
   * Set spacing in the page layout and draw each placeholder block with a `Skeleton` of its own.
   * Assistive technology reads the content as written.
   */
  children?: Snippet;
};
