import type { HTMLAttributes } from 'svelte/elements';

export type MegaMenuLink = {
  id: string;
  label: string;
  href: string;
  description?: string;
};

export type MegaMenuSection = {
  id: string;
  title?: string;
  links: MegaMenuLink[];
};

export type MegaMenuItemWithSections = {
  id: string;
  label: string;
  description?: string;
  sections: MegaMenuSection[];
  submenu?: MegaMenuItem[];
};

export type MegaMenuItemWithSubmenu = {
  id: string;
  label: string;
  description?: string;
  sections?: MegaMenuSection[];
  submenu: MegaMenuItem[];
};

/** A top-level mega-menu item must supply at least one content source: sections or submenu. */
export type MegaMenuItem = MegaMenuItemWithSections | MegaMenuItemWithSubmenu;

/**
 * Where the open content panel is placed.
 * - `inline` keeps the panel in normal flow below the triggers.
 * - `overlay` takes the panel out of flow and anchors it under the trigger row.
 */
export type MegaMenuViewportPlacement = 'inline' | 'overlay';

export type MegaMenuProps = Omit<HTMLAttributes<HTMLElement>, 'children' | 'class' | 'dir'> & {
  /** Top-level trigger/content entries. */
  items: MegaMenuItem[];
  /** Hover opens top-level content instead of click-only mode. @default false */
  openOnHover?: boolean;
  /** Render the shared content viewport wrapper. @default true */
  viewportVisible?: boolean;
  /**
   * `inline` keeps the panel in normal flow below the triggers (the default). `overlay` takes it
   * out of flow and anchors it under the trigger row, for a menu in a header or another
   * fixed-height container. Use `inline` inside a collapsed mobile menu panel, which scrolls and
   * would clip an overlay. Has no effect when `viewportVisible` is `false`.
   * @default "inline"
   */
  viewportPlacement?: MegaMenuViewportPlacement;
  /** Render an active trigger indicator bar. @default true */
  indicatorVisible?: boolean;
  /** Accessible name for the navigation landmark. @default "Main navigation" */
  label?: string;
  /** Text direction used for layout and keyboard navigation. */
  dir?: 'ltr' | 'rtl' | 'auto';
  /** Additional classes merged onto the root element. */
  class?: string;
};
