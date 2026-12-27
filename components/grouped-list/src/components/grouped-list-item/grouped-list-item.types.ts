import type { Snippet } from 'svelte';
import type { HTMLLiAttributes } from 'svelte/elements';

/**
 * What the leading slot holds, which sets its size and alignment: an `icon` (a 28px glyph), an
 * `avatar` (40px), a `media` thumbnail (56px) or a `control` such as a checkbox or radio, which
 * aligns to the first line of a wrapping title.
 */
export type GroupedListItemLeadingKind = 'icon' | 'avatar' | 'media' | 'control';

/**
 * How pressing a time-led row is: `urgent` draws the caption under the time window in the warning
 * colour; `soon` draws the window in the muted text colour.
 */
export type GroupedListItemUrgency = 'urgent' | 'soon';

/** The most lines a row's title or subtitle takes before it ends in an ellipsis. */
export type GroupedListItemLines = 1 | 2;

/** A text action at the end of a row: a small button, or a link drawn as one. */
export type GroupedListItemAction = {
  /** The visible text of the button. */
  label: string;
  /**
   * Identifies the button within its row, so a change to the list cannot turn a focused button
   * into another action. It is a string unique within the row. A keyed button that stays keeps its
   * element and focus, even when it moves within its row; one whose key goes away is removed, and
   * its focus moves to the row. A list that reorders its rows restores focus itself. Without a key the button is tied to its position, so it keeps focus only while
   * nothing before it comes or goes: leave the key out only for a button that changes its label in
   * place, such as Pause then Resume, and key every button of a list that changes. One row may mix
   * both.
   */
  key?: string;
  /**
   * A secondary action by default. Use primary for the row’s main action, and ghost-danger for one
   * that removes or destroys something: red words with no fill at rest. Give it an `icon` too, and
   * words that say what it does, so it never reads as destructive by color alone.
   */
  variant?: 'primary' | 'secondary' | 'ghost-danger';
  /**
   * A decorative icon drawn before the label and hidden from assistive technology. The action's
   * accessible name is its words alone.
   */
  icon?: Snippet;
  /**
   * The action's accessible name, when the visible `label` alone would not tell it apart from the
   * same label on another row, such as "Connect" on every row of a list ("Connect OpenAI"). It
   * should begin with the visible label.
   */
  accessibleName?: string;
  /** Destination URL. The action renders as a link drawn as a button. */
  href?: string;
  /** Called when the action is chosen. */
  onclick?: (event: MouseEvent) => void;
  /**
   * Whether the action is unavailable. It stays focusable and keeps `aria-disabled`, so the
   * reason can be found; choosing it does nothing.
   */
  disabled?: boolean;
  /** Why the action is unavailable, said as its description and its tooltip. */
  disabledReason?: string;
  /**
   * Marks the action as one that changes something (`data-changes`), so an application that holds
   * such controls while its server does not answer holds this one too.
   */
  changes?: boolean;
};

/** Props for the GroupedListItem component. */
export type GroupedListItemProps = Omit<HTMLLiAttributes, 'class' | 'children' | 'title'> & {
  /** The row's main text. With `href`, it becomes the link and the whole row is its target. */
  title: Snippet;
  /** A secondary line under the title, in muted text. A status is a small dot plus a word here, never a badge. */
  subtitle?: Snippet;
  /** A leading icon, thumbnail, avatar or control, drawn before the text. */
  leading?: Snippet;
  /**
   * What the leading slot holds.
   * @default 'icon'
   */
  leadingKind?: GroupedListItemLeadingKind;
  /** A fixed-width column for a time or number, such as "45 min left", drawn before the title. Rows in one list line up. */
  lead?: Snippet;
  /** The time window a time-led row leads with, such as `3–6 pm`, `10 pm–1 am` or `All day`, drawn right-aligned, bold and tabular on one line on the title's first line. Ignored when a `lead` snippet is given. */
  timeWindow?: string;
  /** Free text in a small line under the time window, such as `45 min left`, `starts in 1 h` or `Sun to Tue`. Leave it out and the lead draws no empty line. Used with `timeWindow`. */
  timeCaption?: string;
  /** How pressing the row is. `urgent` draws only the caption in the warning text colour and `soon` mutes the window; left unset, both use their default colours. Used with `timeWindow`. */
  urgency?: GroupedListItemUrgency;
  /** A short age, such as `3d`, drawn with a gray clock before the trailing value. Give it only when the row's information is stale; a fresh row draws no marker. */
  staleAge?: string;
  /**
   * The stale marker's full text, such as `Last checked 11 weeks ago. Hours may have changed.`,
   * set as the marker's `title` and, in place of `staleAge`, heard by a screen reader. Left unset,
   * the `title` is `Stale for 11 wk` and a screen reader hears a hidden `Stale,` followed by the
   * age. A linked row's link covers the marker, so no tooltip shows there. Used with `staleAge`.
   */
  staleLabel?: string;
  /** A trailing 56px photo. It reserves no space when absent. */
  photo?: Snippet;
  /** A trailing value, such as a count or a short status. It is right-aligned and never moves the action column. */
  trailing?: Snippet;
  /** A trailing action such as a menu button. It sits in a fixed-width column, so a changing value never moves its click target. */
  action?: Snippet;
  /**
   * Text actions at the end of the row, each a secondary small button (a link drawn as one when it
   * has `href`), for a row whose action is the point of the row, such as a review waiting on you.
   * They sit above the row's own link. In a row narrower than 26rem, as on a phone, they leave the
   * end of the row for a line of their own under its text, each at its own width from the text's
   * leading edge, never collapsing into a menu, each a 44px target under a coarse pointer.
   */
  actions?: GroupedListItemAction[];
  /** Keep related actions on one line in a narrow row, allowing their labels to wrap. */
  actionsTogether?: boolean;
  /** Draws a trailing chevron. Left unset, a row with `href` draws one. */
  chevron?: boolean;
  /**
   * Keeps the chevron's column on a row that draws no chevron, as reserved space at the end of
   * its content at every width, so the trailing values that share their title's first line end on
   * one edge in a list that mixes linked and unlinked rows.
   * @default false
   */
  chevronColumn?: boolean;
  /**
   * The most lines the title takes, at every width, before it ends in an ellipsis. Left unset,
   * the title wraps unclamped. The whole title stays in the document and in the row's accessible
   * text; pass `tooltip` so a pointer can read what the clamp cut.
   */
  titleLines?: GroupedListItemLines;
  /**
   * The most lines the subtitle takes, at every width, before it ends in an ellipsis. Left unset,
   * the subtitle wraps unclamped.
   */
  subtitleLines?: GroupedListItemLines;
  /**
   * The full title as text. With `subtitleTooltip` it is the row's one native tooltip, on the row
   * itself rather than on a line, so a pointer reads it anywhere on a linked row: the title, a line
   * break, then the subtitle's text.
   */
  tooltip?: string;
  /** The subtitle's full text, the second line of the row's one native tooltip (see `tooltip`). */
  subtitleTooltip?: string;
  /**
   * Fades the row in over the fast duration when it is drawn, for a row that has just arrived in a
   * live list. With reduced motion it appears at once.
   * @default false
   */
  arriving?: boolean;
  /**
   * Marks the row as the current one with a tint.
   * @default false
   */
  selected?: boolean;
  /**
   * Marks the row as a suggestion that is not saved until the person confirms it: a quiet accent
   * text label on a line above the title, with no tint, border or pill.
   * @default false
   */
  suggested?: boolean;
  /**
   * The words of the suggested label, such as "Suggested wording". Used with `suggested`.
   * @default "Suggested"
   */
  suggestedLabel?: string;
  /** Makes the whole row a link to this address. */
  href?: string;
  /** Where to open the link. */
  target?: string;
  /** The link's relationship; `noopener noreferrer` is added for `_blank`. */
  rel?: string;
  /** Custom class merged with `.cinder-grouped-list-item`. */
  class?: string;
};
