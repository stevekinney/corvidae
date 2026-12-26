import type { Snippet } from 'svelte';
/** Orientation of the tab list. */
export type TabsOrientation = 'horizontal' | 'vertical';
/**
 * Shape of the context object provided to Tab and TabPanel children.
 *
 * The contract is split between selection (the bound `value`, exposed via
 * `select` and `isActive`) and roving-tabindex focus management (`register`,
 * `unregister`, `setDisabled`, `isFocusable`). Decoupling lets a
 * selected-but-disabled tab keep `aria-selected="true"` while the tab stop
 * (`tabindex="0"`) shifts to the first enabled tab — so the tablist always
 * has a reachable entry point.
 */
export type TabsContext = {
  /** The currently active tab value. */
  readonly value: string;
  /** Layout orientation, forwarded to TabList for `aria-orientation`. */
  readonly orientation: TabsOrientation;
  /**
   * Whether the tabs are in their narrow form, where a select stands in for the tab bar and the
   * TabList is hidden. The tab buttons stay mounted, so they keep registering and naming their
   * panels.
   */
  readonly collapsed: boolean;
  /** Whether the bar is a list of the caller's links rather than a tab list. */
  readonly links: boolean;
  /** Whether focus movement also activates a tab (per WAI-ARIA pattern). */
  readonly activateOnFocus: boolean;
  /**
   * Per-root base id used to namespace tab and panel ids so that two Tabs
   * instances sharing the same tab value do not produce duplicate DOM ids.
   * Derived ids take the form `${baseId}-tab-${value}` and
   * `${baseId}-panel-${value}`.
   */
  readonly baseId: string;
  /** Activate a tab by value. */
  select: (next: string) => void;
  /** Activate the tab of a panel the browser has shown on its own, unless that tab is disabled. */
  reveal: (value: string) => void;
  /** True when `candidate` is the active tab. */
  isActive: (candidate: string) => boolean;
  /** Registers ordered tab metadata during rendering so SSR can calculate tabindex. */
  registerOrder: (value: string, disabled: boolean) => void;
  /** Attaches the hydrated tab element used exclusively for imperative focus. */
  attachButton: (value: string, button: HTMLElement) => void;
  /** Remove a tab from the registry on unmount. */
  unregister: (value: string) => void;
  /**
   * Record the label (and an optional muted note, such as a count) a registered tab shows in the
   * narrow form's select. Safe no-op for an unregistered tab.
   */
  setLabel: (value: string, label: string, note?: string) => void;
  /**
   * Sync the disabled state for a registered tab. Safe no-op when called
   * before `register` has run (e.g., during the first paint of a Tab whose
   * disabled-sync effect fires before its registration effect).
   */
  setDisabled: (value: string, disabled: boolean) => void;
  /**
   * Whether `candidate` should currently hold `tabindex="0"`. Reads
   * reactive registry state, so callers MUST invoke this inside a
   * `$derived` or `$effect` to stay current — a plain assignment captures
   * a stale snapshot.
   */
  isFocusable: (candidate: string) => boolean;
  /** Tab buttons forward `keydown` here for shared arrow-key navigation. */
  handleKeydown: (event: KeyboardEvent) => void;
};
export type TabsProps = {
  /** Bound active tab value. */
  value?: string;
  /** Intercept a proposed tab value before the bindable value is written. Return a replacement value to transform it. */
  onValueChangeRequest?: (next: string) => string | void;
  /** Notify after the bindable value has been committed. */
  onValueChange?: (next: string) => void;
  /** Layout orientation. Affects which arrow keys move between tabs. @default "horizontal" */
  orientation?: TabsOrientation;
  /**
   * The tabs go to other places: each Tab takes an `href` and the bar is a list of links, with the
   * current one marked `aria-current="page"`. It has no tab roles and no roving focus, and it
   * scrolls sideways rather than collapsing into a select.
   * @default false
   */
  links?: boolean;
  /**
   * Fill the available space when Tabs is placed inside a bounded flex parent,
   * letting the active TabPanel occupy the remaining height.
   * @default false
   */
  fill?: boolean;
  /**
   * Collapses a horizontal tab bar into a select reading "Access" when the bar does not fit
   * its container, measured as FilterBar measures its row: the bar's content width against the
   * width it has. Tabs that fit stay a bar at every width, so a phone with three short tabs keeps
   * them. The tabs stay in the page, hidden, and the panels keep their names. Set `false` to keep
   * a bar that scrolls sideways instead. Vertical tabs never collapse.
   * @default true
   */
  collapseOnOverflow?: boolean;
  /**
   * Viewport width below which a horizontal tab bar always collapses to the select, whether or not
   * it fits. A simple CSS length such as `'640px'`, or `false` for no viewport rule. Vertical tabs
   * never collapse. Default `false`.
   */
  collapseBelow?: string | false;
  /**
   * The select's accessible name, which is not drawn: the trigger shows only the current tab's
   * label. Default `"Tab"`.
   */
  collapseLabel?: string;
  /**
   * How wide the select that stands in for the bar is. `fill` takes the bar's whole width, up to
   * 24rem. `auto` is as wide as the current tab's label and set in the size of body text, for a bar
   * inside a section, where a full field would outweigh the heading above it.
   * @default "fill"
   */
  collapseWidth?: 'fill' | 'auto';
  /**
   * Leaves out the select that stands in for a bar that does not fit, while the open panel shows
   * something with a way back of its own, such as one item of a list on a phone. A bar that fits
   * stays. The panel must offer that way back: without it nothing on screen changes the tab.
   * @default false
   */
  collapseHidden?: boolean;
  /** Keep the collapsed selector's painted face compact while extending its touch target. */
  compactTouch?: boolean;
  /**
   * When true (default for horizontal), focusing a tab also activates it
   * (the panel updates immediately). Vertical defaults to manual activation
   * — the user moves focus with arrows, then presses Enter or Space.
   */
  activateOnFocus?: boolean;
  /** Additional class names merged with `.cinder-tabs`. */
  class?: string;
  /** Tab and TabPanel children. */
  children: Snippet;
};
