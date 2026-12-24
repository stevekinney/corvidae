import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
export type NavigationVariant = 'horizontal' | 'mobile';
export type NavigationPlacement = 'top' | 'bottom';
export type NavigationLabelVisibility = 'always' | 'active' | 'never';
export type NavigationMenuTogglePlacement = 'after-brand' | 'before-brand';
/** Attributes injected into the consumer's toggle button via the menuToggle snippet parameter. */
export type NavigationToggleAttributes = {
  /**
   * Set on the client only. Server HTML leaves it out, because the browser reports a popover's
   * expanded state itself and a written one would go stale with no script.
   */
  'aria-expanded'?: 'true' | 'false';
  'aria-controls': string;
  /**
   * The items region's id: the browser opens and closes the menu from a native `<button>` that
   * carries it, with no script. Spread every attribute onto the button.
   */
  popovertarget?: string;
  /** Client-only click handler. Omitted during SSR to avoid forwarding function props in server markup. */
  onclick?: (event: MouseEvent) => void;
  /** Bridges keyboard focus into the portaled menu after positioning is ready. */
  onkeydown?: (event: KeyboardEvent) => void;
};
/** Context passed to the items snippet so items can adapt their layout. */
export type NavigationItemsContext = {
  variant: NavigationVariant;
  placement?: NavigationPlacement;
  labelsVisible?: NavigationLabelVisibility;
};
export type NavigationProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  /** Custom class merged onto the root `<nav>` element. */
  class?: string;
  /**
   * Visual placement mode. `bottom` renders a mobile tab-bar composition, but
   * still does not fix or stick itself to the viewport.
   *
   * @default "top"
   */
  placement?: NavigationPlacement;
  /**
   * Label visibility for mobile bottom-tab compositions. Hidden labels remain in
   * the accessibility tree when wrapped in `[data-cinder-navigation-label]`.
   *
   * @default "always"
   */
  labelsVisible?: NavigationLabelVisibility;
  /**
   * Draws a line between the bar and the page: under a top bar, above a bottom one. Set `false`
   * for a bar set apart by its surface alone.
   *
   * @default true
   */
  divided?: boolean;
  /**
   * Placement for the collapsible mobile menu toggle in top navigation bars.
   * Ignored for `placement="bottom"`.
   *
   * @default "after-brand"
   */
  menuTogglePlacement?: NavigationMenuTogglePlacement;
  /**
   * How a top bar with no `menuToggle` handles links that do not fit on one line: `wrap` moves them
   * onto further lines. A collapsible bar and a bottom bar ignore it.
   *
   * @default "nowrap"
   */
  overflow?: 'nowrap' | 'wrap';
  brand?: Snippet;
  /** Receives a context object with the current variant. */
  items: Snippet<[NavigationItemsContext]>;
  actions?: Snippet;
  /** Snippet receiving toggle button attributes. Consumer renders the actual <button> and should mark decorative glyphs or icons inside it as aria-hidden so the button name comes from text or aria-label, not the ornament. */
  menuToggle?: Snippet<[NavigationToggleAttributes]>;
  /** Two-way bindable open state of the mobile menu. */
  mobileMenuOpen?: boolean;
  /** Called with the new state when the bar opens or closes its mobile menu. Not called when the parent sets `mobileMenuOpen`. */
  onMobileMenuOpenChange?: (open: boolean) => void;
  /** Accessible name for the <nav> landmark. Wins over any aria-label passed via rest. Default 'Main navigation'. @default "Main navigation" */
  label?: string;
};
