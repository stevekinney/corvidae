import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
/** Number of columns in the stat grid, or 'auto' for responsive auto-fit. */
export type StatisticGroupColumns = 1 | 2 | 3 | 4 | 'auto';
/**
 * The one edge a `cards` stat draws (COR-1821): a hairline `border`, or a soft `shadow` with no
 * visible border. It only changes the `cards` variant, the one that gives each stat a card of its own.
 */
export type StatisticGroupEdge = 'border' | 'shadow';
/** Visual variant for the stat group container. */
export type StatisticGroupVariant = 'default' | 'cards' | 'shared-borders' | 'plain';
/** How large the statistics are: the dashboard size, or a marketing stat band. */
export type StatisticGroupSize = 'default' | 'display';
export type StatisticGroupProps = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /**
   * Optional accessible label for the whole stat set. When provided, the
   * container becomes `role="group"` and uses this value as its accessible name.
   */
  label?: string;
  /**
   * Grid column count. `'auto'` uses auto-fit with minmax for responsive layout.
   * @default 'auto'
   */
  columns?: StatisticGroupColumns;
  /**
   * Visual variant; surfaced as `data-cinder-variant` for CSS styling.
   * - `'default'` — the GroupedList's surface (the raised fill, no border, the surface
   *   radius), with dividers between stats when
   *   `columns` is a fixed count, or `'auto'` with exactly three or exactly four statistics.
   *   An auto group of three draws the dividers `columns={3}` does, and an auto group of four
   *   draws the dividers `columns={4}` does at the same layout. Any other `columns='auto'` has
   *   no dividers: an auto-fit grid's column count is unbounded, so CSS cannot tell which cells
   *   end a row.
   * - `'cards'` — each stat gets a card of its own, with the one edge `edge` names.
   * - `'shared-borders'` — single outer border with 1px gap dividers between stats.
   * - `'plain'` — no surface, border, padding or divider, and values a step smaller, for a
   *   stat or two set in the page flow under a `Spotlight` without competing with it.
   * @default 'default'
   */
  variant?: StatisticGroupVariant;
  /**
   * With `variant="cards"`, the one edge each stat's card draws: a flat `'border'`, or a `'shadow'`
   * with no visible border, as a raised card has. The other variants have their own borders and
   * ignore it.
   * @default 'border'
   */
  edge?: StatisticGroupEdge;
  /**
   * How large the statistics are; surfaced as `data-cinder-size` for `'display'`. `'default'`
   * suits a dashboard. `'display'` is a marketing stat band: large bold values in accent text
   * with the label beneath, centred items and generous spacing. It composes with every variant.
   * @default 'default'
   */
  size?: StatisticGroupSize;
  /** Statistic children, typically one or more `<Statistic>` components. */
  children: Snippet;
  /** Additional class names merged with `.cinder-statistic-group`. */
  class?: string;
};

/** Schema generator surface for StatisticGroup — excludes native attributes except supported styling hooks. */
export interface StatisticGroupSchemaProps {
  /**
   * Optional accessible label for the whole stat set. When provided, the
   * container becomes `role="group"` and uses this value as its accessible name.
   */
  label?: string;
  /**
   * Grid column count. `'auto'` uses auto-fit with minmax for responsive layout.
   * @default 'auto'
   */
  columns?: StatisticGroupColumns;
  /**
   * Visual variant; surfaced as `data-cinder-variant` for CSS styling.
   * - `'default'` — the GroupedList's surface (the raised fill, no border, the surface
   *   radius), with dividers between stats when
   *   `columns` is a fixed count, or `'auto'` with exactly three or exactly four statistics.
   *   An auto group of three draws the dividers `columns={3}` does, and an auto group of four
   *   draws the dividers `columns={4}` does at the same layout. Any other `columns='auto'` has
   *   no dividers: an auto-fit grid's column count is unbounded, so CSS cannot tell which cells
   *   end a row.
   * - `'cards'` — each stat gets a card of its own, with the one edge `edge` names.
   * - `'shared-borders'` — single outer border with 1px gap dividers between stats.
   * - `'plain'` — no surface, border, padding or divider, and values a step smaller, for a
   *   stat or two set in the page flow under a `Spotlight` without competing with it.
   * @default 'default'
   */
  variant?: StatisticGroupVariant;
  /**
   * With `variant="cards"`, the one edge each stat's card draws: a flat `'border'`, or a `'shadow'`
   * with no visible border, as a raised card has. The other variants have their own borders and
   * ignore it.
   * @default 'border'
   */
  edge?: StatisticGroupEdge;
  /**
   * How large the statistics are; surfaced as `data-cinder-size` for `'display'`. `'default'`
   * suits a dashboard. `'display'` is a marketing stat band: large bold values in accent text
   * with the label beneath, centred items and generous spacing. It composes with every variant.
   * @default 'default'
   */
  size?: StatisticGroupSize;
  /** Statistic children, typically one or more `<Statistic>` components. */
  children: Snippet;
  /** Additional class names merged with `.cinder-statistic-group`. */
  class?: string;
  /** Inline style string applied to the `.cinder-statistic-group` root. */
  style?: string;
}
