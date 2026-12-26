import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** A single option available within a select or choice facet. */
export type FacetOption = {
  /** The value submitted when this option is selected. */
  value: string;
  /** The human-readable label shown in the option list. */
  label: string;
  /** When true, the option is visible but not selectable. */
  disabled?: boolean;
  /**
   * How many rows this option would match, drawn at the end of its row in a choice facet's
   * popover ("Chats 5"). It reads as part of the row's accessible name. Zero is shown.
   */
  count?: number;
  /**
   * The label is an identifier (a price version, a model name). It is drawn in the monospace face:
   * in a select facet's list and on its control while it is chosen, as a `Select` option's `code`
   * draws it, and in a choice facet's popover row and the Filter menu. The row that clears a select
   * facet keeps the default face.
   */
  code?: boolean;
};

/**
 * An always-visible single-choice facet, drawn as a Select that reads "Kind: All". Choosing the
 * placeholder row clears the facet. It never becomes a chip: its value is on the control.
 */
export type SelectFacet = {
  /** Discriminant that determines how the facet is rendered. */
  type: 'select';
  /** Unique key used to identify this facet in the applied-filter map. */
  key: string;
  /** Accessible label for the facet control, and the prefix before its value ("Kind:"). */
  label: string;
  /** Text of the row that clears the facet, and what the control reads while it is clear. Defaults to `All`. */
  placeholder?: string;
  /** Options available for selection. */
  options: readonly FacetOption[];
  /** Whether the facet control is disabled. */
  disabled?: boolean;
};

/**
 * A facet drawn as an add-facet chip ("+ Started by") that opens a popover of options. A facet
 * with a value becomes a tinted chip that reads "Started by: Chats, Goals" with an x that removes it.
 */
export type ChoiceFacet = {
  /** Discriminant that determines how the facet is rendered. */
  type: 'choice';
  /** Unique key used to identify this facet in the applied-filter map. */
  key: string;
  /** The chip's label, and the popover's title unless `title` is set. */
  label: string;
  /** Title drawn at the top of the popover. Defaults to `label`. */
  title?: string;
  /** Options, in the order they are drawn. */
  options: readonly FacetOption[];
  /**
   * Whether more than one option can be chosen. When true the popover is a list of checkboxes
   * whose footer reads "Matches any selected" beside a Clear link, and a change reports
   * through `onFacetValuesChange`. When false it is a list of radio rows and a change reports
   * through `onFacetChange`. Defaults to `true`.
   */
  multiple?: boolean;
  /** Footer text of a multiple choice popover. Defaults to `Matches any selected`. */
  matchLabel?: string;
  /** Whether the facet control is disabled. */
  disabled?: boolean;
};

/** The tone of the dot on a toggle facet. */
export type ToggleFacetTone = 'warning' | 'danger' | 'info' | 'success' | 'neutral';

/**
 * A facet that is either on or off, drawn as a chip with a dot and a count ("Missed runs 1").
 * Use it for a warning filter that sits beside the segments without being one of them, because
 * a row can be both in a segment and in the filter.
 */
export type ToggleFacet = {
  /** Discriminant that determines how the facet is rendered. */
  type: 'toggle';
  /** Unique key used to identify this facet in the applied-filter map. */
  key: string;
  /** The chip's label. */
  label: string;
  /** How many rows the filter would match, drawn after the label. Zero is shown. */
  count?: number;
  /** Tone of the dot before the label. Defaults to `warning`. */
  tone?: ToggleFacetTone;
  /**
   * Keeps the chip out of the row: it is a checkbox row of the Filter menu in every layout, opened
   * by one icon button, and while it is on the row shows it as a removable chip. Default `false`.
   */
  menuOnly?: boolean;
  /** Whether the facet control is disabled. */
  disabled?: boolean;
};

/**
 * A facet rendered by a consumer-supplied snippet. Use for date-range pickers,
 * comboboxes, or any control that cannot be expressed as a select list.
 */
export type CustomFacet = {
  /** Discriminant that determines how the facet is rendered. */
  type: 'custom';
  /** Unique key used to identify this facet in the applied-filter map. */
  key: string;
  /** Accessible label for the facet, and its row in the narrow form's Filter menu. */
  label: string;
  /**
   * Keeps the facet out of the row: its control is a row of the Filter menu in every layout, opened
   * by one icon button. A custom control is wide, so a filter that is rarely used takes no room
   * a segment or a chip needs. While it has an applied filter, the row shows it as a removable chip
   * ("Failed at step: charge-card"). Default `false`.
   */
  menuOnly?: boolean;
  /**
   * What the facet's row in the Filter menu says it is set to, for a control that is a setting and
   * not a filter: a live-updates switch says "On" or "Off" where a filter would say "Any". It
   * makes no chip and is not announced as an applied filter. Defaults to the applied value, or Any.
   */
  summary?: string;
  /**
   * Consumer-supplied snippet that renders the full facet control. Receives
   * the bar-level `disabled` state — the snippet MUST apply it to its own
   * control(s), since FilterBar cannot reach inside consumer markup.
   */
  control: Snippet<[{ value: string; onValueChange: (value: string) => void; disabled: boolean }]>;
};

/** Union of all supported facet definition types. */
export type FacetDefinition = SelectFacet | ChoiceFacet | ToggleFacet | CustomFacet;

/** An applied filter entry: a facet key paired with its current value and display label. */
export type AppliedFilter = {
  /** The key of the facet this filter belongs to. A filter with no matching facet draws its own row in the narrow Filter menu. */
  key: string;
  /** The current value of the filter. For a multiple choice facet it is the values joined by a comma. */
  value: string;
  /** The human-readable label of the facet. */
  label: string;
  /**
   * The chosen values of a multiple choice facet, which `value` cannot carry without a separator
   * an option's own value might contain. When present it wins over `value`.
   */
  values?: readonly string[];
  /**
   * How many filters this entry stands for in the Filter button's count, such as the conditions of
   * one query.
   * @default 1
   */
  count?: number;
  /**
   * Whether the narrow bar draws this filter as a chip under its controls. Set it to `false` while
   * the page shows the filter itself, such as in an open query builder. The Filter button still
   * counts it and the menu still holds it.
   * @default true
   */
  chipVisible?: boolean;
};

/** One status segment in the bar's leading control, such as "Waiting on you 2". */
export type FilterSegment = {
  /** Value reported through `onSegmentChange` and matched against `segmentValue`. */
  value: string;
  /** The segment's label. */
  label: string;
  /** How many rows the segment would show. It is part of the accessible name; zero is shown. */
  count?: number | 'pending';
  /** Whether the segment can be chosen. */
  disabled?: boolean;
};

/**
 * How the bar is drawn. `wide` shows the segments, the facet chips and the search field in one
 * row. `search-folded` folds the search field to an icon button first and keeps the segments.
 * `medium` also collapses the segments to a select, and, when the row still cannot hold them, moves
 * the unapplied chips one at a time into a Filter menu behind an icon button (`foldOrder`).
 * `narrow` shows only the select and a Filter menu that holds every facet and the search. Search
 * folds away before the segments do.
 */
export type FilterBarLayout = 'wide' | 'search-folded' | 'medium' | 'narrow';

/**
 * The segments and the name that goes with them. A bar that draws segments names them, because
 * what they choose differs by page ("Status", "Show", "Kind") and no default is right for all of
 * them. Any array, an empty one and a loading skeleton's placeholders included, needs the label.
 */
type FilterBarSegmentProps =
  | {
      /**
       * Segments drawn first in the row ("All 19", "Waiting on you 2"). The first is the default.
       * Below the wide layout they collapse to one select reading "Show: All 19", the prefix being
       * `segmentsLabel`.
       */
      segments: readonly FilterSegment[];
      /**
       * Accessible name of the segments and the prefix before the value in the collapsed select.
       * Required whenever `segments` is passed; it has no default.
       */
      segmentsLabel: string;
    }
  | {
      segments?: undefined;
      segmentsLabel?: undefined;
    };

/**
 * Props for the FilterBar component.
 *
 * A single-row filtering toolbar: status segments, facets drawn as selects or chips, and a search
 * field. It never wraps, and it collapses by width instead.
 */
export type FilterBarProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> &
  FilterBarSegmentProps & {
    /** Accessible label for the filter toolbar region. Required for screen readers. */
    'aria-label'?: string;
    /** Visible label for the Filter menu button, such as "Add filter". Blank or whitespace-only values use the default: "Filter" in the narrow form and an icon-only button named "Filter" in the medium form. */
    menuLabel?: string;
    /** The chosen segment's value. Defaults to the first segment. */
    segmentValue?: string;
    /** Current text search query. When provided, the search field is controlled. */
    searchQuery?: string;
    /** Whether to render the search field. Defaults to `true`. */
    searchVisible?: boolean;
    /** Placeholder text shown in the search field. */
    searchPlaceholder?: string;
    /** Accessible label for the search input. Defaults to 'Search'. */
    searchAriaLabel?: string;
    /**
     * Which end of the row the search field sits at. A bar with segments or chips puts it at the
     * `end`; a bar of selects alone puts it at the `start`.
     */
    searchPosition?: 'start' | 'end';
    /**
     * Facet definitions rendered as filter controls. Each entry is a select, a choice, a toggle
     * or a custom snippet-driven facet.
     */
    facets?: readonly FacetDefinition[];
    /**
     * The facets that have a value. A select facet reads its value here, a choice facet draws a
     * tinted chip for its entry, and a toggle facet is on while it has an entry. Controlled by
     * the consumer; each entry is a key/value/label triple.
     */
    appliedFilters?: readonly AppliedFilter[];
    /**
     * Where the applied filters are drawn in the row. `trailing` (the default) is design row 53i of
     * the agreed canvas: the chips still waiting for a value come first, then each applied choice
     * chip, so a facet's place does not depend on whether it has a value. `leading` reads in the
     * order a person built the query: every applied filter drawn as a chip (an applied choice or
     * toggle chip, an applied filter no facet draws, an applied `menuOnly` facet) first, in the
     * order of `appliedFilters`; then the add chips still waiting for a value (choice and toggle),
     * in `facets` order; then the select and custom facets, in `facets` order. A select or custom
     * facet keeps its value on its own control, so it is not an applied chip. The Filter menu
     * button keeps its place. In the narrow Filter menu, leading lists applied filters in
     * `appliedFilters` order, then unused facets in `facets` order, then Search. Carried on the root as
     * `data-cinder-applied-placement` only when `leading`.
     */
    appliedPlacement?: 'trailing' | 'leading';
    /**
     * The keys of the choice and toggle facets, least used first, in the order their chips move into
     * a Filter menu when the medium form cannot hold them. A chip with an applied filter never moves,
     * so a filter that is on stays visible and removable; the bar folds to `narrow` only once every
     * unapplied chip has moved. Facets left out fold after those named, from the end of the list.
     */
    foldOrder?: readonly string[];
    /**
     * Force a layout. By default the bar follows the viewport (phone under 640px, tablet under
     * 1024px) and narrows further when its own width cannot hold the wider form.
     */
    layout?: 'auto' | FilterBarLayout;
    /** When true, all filter controls and chips are disabled. */
    disabled?: boolean;
    /** Additional CSS classes applied to the root element. */
    class?: string;
    /** Fires when a segment is chosen. */
    onSegmentChange?: (value: string) => void;
    /** Fires when the search query changes. */
    onSearchChange?: (query: string) => void;
    /**
     * Fires when a select, single choice, toggle or custom facet changes, with the facet key and
     * the new value. A cleared facet reports an empty string.
     */
    onFacetChange?: (key: string, value: string) => void;
    /** Fires when a multiple choice facet changes, with the facet key and every chosen value. */
    onFacetValuesChange?: (key: string, values: readonly string[]) => void;
    /** Fires when an applied filter chip is removed. */
    onFilterRemove?: (key: string) => void;
  };
