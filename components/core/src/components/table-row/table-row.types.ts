import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * Discriminated union for row selection props.
 *
 * - Active branch: supply `selected` + `onSelectedChange` + `selectionLabel`.
 * - Opt-out branch: supply `selectionDisabled: true` — renders an empty alignment cell.
 * - Inert branch: supply nothing — only valid when `Table.selectable` is false or
 *   the row is inside `TableHeader`.
 *
 * Note: Svelte 5's `$props()` merges discriminated union branches into a flat
 * object at destructuring time. TypeScript cannot narrow the active vs inert
 * branch after destructuring. Runtime validation enforces the contract when
 * `Table.selectable` is true — both `selected` and `selectionLabel` are
 * required together and `onSelectedChange` must be present.
 */
export type TableRowSelectionProps =
  | {
      /** Whether the row's selection checkbox is checked. Required in selectable tables alongside `onSelectedChange` and `selectionLabel`. */
      selected: boolean;
      onSelectedChange: (next: boolean) => void;
      selectionLabel: string;
      selectionDisabled?: false;
    }
  | {
      /** When true, renders a disabled selection checkbox for this row, preventing selection while keeping the alignment cell. */
      selectionDisabled: true;
      selected?: undefined;
      onSelectedChange?: undefined;
      /**
       * Accessible name for the disabled selection checkbox. Provide a localised
       * string to override the English default ("Selection not allowed for this
       * row"). The library cannot localise on the consumer's behalf, so this is
       * the seam for non-English applications or custom phrasing.
       */
      selectionLabel?: string;
    }
  | {
      selected?: undefined;
      onSelectedChange?: undefined;
      selectionLabel?: undefined;
      selectionDisabled?: undefined;
    };

export type TableRowProps = Omit<HTMLAttributes<HTMLTableRowElement>, 'class'> & {
  /** Additional class names merged with `.cinder-table__row`. */
  class?: string;
  /** Marks the current row. The consumer is responsible for marking only one row current per table. */
  current?: boolean;
  /**
   * Attaches this body row to the row before it, for a row that belongs to it, such as a
   * full-width note about it (a Callout in a cell that spans every column). No divider falls
   * between the two, so the divider under this row is the pair's. Hovering either row tints both,
   * and the row before's open or current tint covers this row too. In a selectable table an
   * attached row takes no selection props and draws an empty selection cell: the row before it is
   * the one selected.
   * @default false
   */
  attached?: boolean;
  /** Cell children (TableCell or TableHeaderCell). */
  children: Snippet;
} & TableRowSelectionProps;
