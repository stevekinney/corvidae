import type { Snippet } from 'svelte';
/**
 * Input placements accepted by the `placement` prop: all twelve of floating-ui's standard
 * placements. Floating-ui's `flip` middleware may still resolve the panel to a different one at
 * runtime; the resolved value is exposed on `data-cinder-placement`. A readout that sits beside a
 * point and lines up with it (a chart tooltip) asks for `right-start`, `right-end`, `left-start`
 * or `left-end` directly (Loupe audit round four, 2026-12-17).
 */
export type PopoverPlacement =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'top-start'
  | 'top-end'
  | 'bottom-start'
  | 'bottom-end'
  | 'right-start'
  | 'right-end'
  | 'left-start'
  | 'left-end';
export type PopoverRole = 'dialog' | 'group' | 'listbox';
export type PopoverFocusManagement = 'panel' | 'preserve';
export type PopoverWidthMode = 'content' | 'match-anchor' | 'menu' | 'none';
/** What the `trigger` snippet is given, to spread on the button that opens the popover. */
export type PopoverTriggerAttributes = {
  /** Names the served panel, so the button opens it before any script. Gone once mounted. */
  popovertarget?: string | undefined;
  /** Marks this popover's own button, so the stylesheet tints it and no other while open. */
  'data-cinder-popover-opener'?: string | undefined;
};
export type PopoverProps = {
  /** Optional panel id. Defaults to a generated `cinder-popover-*` id. */
  id?: string;
  /** Open state. Bindable. Default `false`. */
  open?: boolean;
  /** Anchor placement. Default `'bottom-start'`. */
  placement?: PopoverPlacement;
  /** Distance in px between trigger and panel. Default `8`. */
  offset?: number;
  /** Render a directional arrow on the panel, except while its content has to scroll. Default `false`. */
  arrowVisible?: boolean;
  /** Accessible name. Sets `aria-label` when `ariaLabelledby` is not supplied. */
  label?: string;
  /** Id of an element labelling the panel. Wins over `label`. */
  ariaLabelledby?: string;
  /**
   * Whether the docked phone sheet shows `label` as a visible heading. The heading tells a person
   * which control the sheet belongs to once it has left the trigger; it is never drawn on the
   * anchored panel, which sits against its trigger. Pass `false` when the label is only an
   * accessible name (a generic "Guidance", say) so the sheet does not gain a heading the anchored
   * panel lacks. Default `true`.
   */
  titleVisible?: boolean;
  /**
   * Whether the phone sheet draws its own X. The anchored panel never has one. Pass `false` when the
   * content ends in its own way out, such as a Done button, so the sheet does not offer two.
   * @default true
   */
  closeButtonVisible?: boolean;
  /** Explicit anchor element. Wins over the snippet-resolved focusable. */
  triggerRef?: HTMLElement | null;
  /** Panel content. Required. */
  children: Snippet;
  /**
   * Optional trigger snippet rendered inside a wrapper. Without `lazy`, the panel is in the server
   * HTML and the button that spreads the snippet's argument opens it with no script.
   */
  trigger?: Snippet<[PopoverTriggerAttributes]>;
  /**
   * Draws the panel only while it is open: nothing in the server HTML, portaled once mounted, and a
   * `Drawer` below `sheetBelow`. Without a `trigger` a popover always works this way. Default
   * `false`.
   */
  lazy?: boolean;
  /** ARIA role for the panel. Default `'dialog'`. */
  role?: PopoverRole;
  /** Focus behavior for each open session. Default `'panel'`. */
  focusManagement?: PopoverFocusManagement;
  /** Optional callback for choosing the element that receives initial panel focus. */
  initialFocus?: (panel: HTMLElement) => HTMLElement | null;
  /** Additional elements treated as inside for outside dismissal. */
  outsideClickIgnoreRefs?: Array<() => Element | null>;
  /** Whether Popover owns trigger ARIA wiring. Default `true`. */
  wireTriggerAria?: boolean;
  /**
   * Whether Escape closes the Popover. Default `true`. Set `false` when a parent
   * composite widget (e.g. Combobox) owns Escape for the whole interaction, so the
   * Popover does not shadow the parent's handler while its panel is open.
   */
  closeOnEscape?: boolean;
  /** Floating panel width strategy. Default `'content'`. */
  widthMode?: PopoverWidthMode;
  /**
   * Viewport width below which the popover opens as a bottom sheet instead of
   * a panel anchored to its trigger. With `focusManagement: 'panel'` the
   * content renders in a modal `Drawer` at its bottom placement, which owns
   * focus, Escape, and dismissal, and stays there until it closes; with
   * `'preserve'` (focus stays on the trigger, as in Combobox) the panel itself
   * docks to the bottom edge and keeps every other behavior. An open panel
   * that is not in a `Drawer` docks when the viewport narrows past this width
   * and goes back to its trigger when it widens. A simple CSS length such as
   * `'640px'`, or `false` to always anchor. Default `'640px'`.
   */
  sheetBelow?: string | false;
  /** Extra class merged onto the portaled scope wrapper, which a served panel does not have. */
  portalScopeClass?: string;
  /** Extra class merged onto `.cinder-popover`. */
  class?: string;
  /** Called with the new state when the popover closes itself. Not called when the parent sets `open`. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Called once the panel's exit transition has genuinely finished and it
   * has fully unmounted (see `_internal/OVERLAY-POLICY.md` § "Transition
   * lifecycle"). Popover keeps its own panel mounted for the whole exit
   * transition — driven by `data-cinder-closing`, not an `{#if}` gate around
   * its own root — so a CONSUMER that composes Popover and wraps it in its
   * own `{#if}` keyed directly on the same condition that flips `open` false
   * would destroy the whole component instance before this exit ever gets a
   * chance to play. Use this callback to decouple that wrapping condition
   * from the live open state: keep the composing consumer's own mount gate
   * true until this fires, then clear it.
   */
  onExitComplete?: () => void;
};
