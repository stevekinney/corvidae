import type {
  DataAttributes,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

// `data-*` is restored once, outside the union below (see `union-props.ts`).
type SharedHtmlAttributes = WithoutDataAttributes<
  Omit<HTMLAttributes<HTMLUListElement>, 'class' | 'children'>
>;

/** Where the quick-add row posts, and the name its text goes under: `action` needs a `name`. */
type QuickAddSubmission =
  | {
      /**
       * The URL the quick-add row posts to natively. It shows the row, and with no `onItemAdd` the
       * browser sends it, hydrated or not. With both, a hydrated page calls `onItemAdd` and sends
       * nothing itself, and an unhydrated page posts here. Requires `name`.
       */
      action?: undefined;
      /** The name the quick-add text is submitted under. Required with `action`. */
      name?: string;
    }
  | { action: string; name: string };

/** Props for the GroupedList component. */
export type GroupedListProps = SharedHtmlAttributes &
  DataAttributes & {
    /** A header drawn above the group, outside its surface and on its edge, in small muted text. It also names the list. */
    header?: string;
    /** A note drawn under the group, outside its surface and on its edge, in small muted text. */
    footer?: string;
    /**
     * A link to the full set when the group shows only part of it ("View the whole History"), drawn
     * under the group as a Cinder `Link` in its `more` form, on the group's edge, as the header and footer are. It renders after
     * `footer` when both are set. Use it instead of a link placed after the GroupedList, which nothing
     * spaces or insets. It always navigates, so it takes an `href` and no callback.
     */
    more?: { label: string; href: string };
    /** The rows: GroupedListItem elements. */
    children?: Snippet;
    /**
     * Draws a line between rows. Set `false` for a list with none, where each row gets a little
     * more room instead.
     * @default true
     */
    divided?: boolean;
    /**
     * Draws an edge around the group in the light theme, where its surface is the same white as the
     * page. Set `false` for a group with no line in either theme: it takes the
     * `--cinder-surface-inset` tint instead, and forced colors still draws a border.
     * @default true
     */
    edged?: boolean;
    /**
     * How time-led rows size their time column. `fixed` gives every list the same width, set with
     * `--cinder-grouped-list-item-time-column-width`. `widest` makes one column as wide as the
     * list's widest window or caption, so no window runs past it and short ones leave no gap; in a
     * narrow box a long window wraps after its dash so the name keeps its room. A page sets the
     * column's minimum with `--cinder-grouped-list-item-time-column-min-width`.
     * @default 'fixed'
     */
    timeColumn?: 'fixed' | 'widest';
    /**
     * Adds a quick-add first row: a leading accent "+", a borderless input and a submit button.
     * Submitting calls this with the trimmed text and clears the input; an empty entry is ignored.
     * `action` adds the row too.
     */
    onItemAdd?: (value: string) => void;
    /**
     * The quick-add form's method. `get` puts the field values in the URL.
     * @default 'post'
     */
    method?: 'get' | 'post';
    /** Extra values the quick-add form submits, by name, each rendered as a hidden input. */
    hiddenFields?: Record<string, string>;
    /**
     * Accessible name of the quick-add input.
     * @default 'Add an item'
     */
    addLabel?: string;
    /** Placeholder text of the quick-add input. Left unset, it shows the label. */
    addPlaceholder?: string;
    /**
     * Label of the button that commits the quick-add text. It is always in the row, so a person on a
     * phone, with no visible Enter key, can see how to add the entry.
     * @default 'Add'
     */
    addSubmitLabel?: string;
    /** Custom class merged with `.cinder-grouped-list`. */
    class?: string;
  } & QuickAddSubmission;
