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
export type PopoverProps = {
  /** Optional panel id. Defaults to a generated `cinder-popover-*` id. */
  id?: string;
  /** Open state. Bindable. Default `false`. */
  open?: boolean;
  /** Anchor placement. Default `'bottom-start'`. */
  placement?: PopoverPlacement;
  /** Distance in px between trigger and panel. Default `8`. */
  offset?: number;
  /** Render a directional arrow on the panel. Default `false`. */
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
  /** Explicit anchor element. Wins over the snippet-resolved focusable. */
  triggerRef?: HTMLElement | null;
  /**
   * Element the panel is placed against and takes its `match-anchor` width from, when that is not
   * the trigger: a button inside a field can open a panel that lines up with the whole field. The
   * trigger keeps its ARIA wiring and gets focus back.
   */
  anchorRef?: HTMLElement | null;
  /** Panel content. Required. */
  children: Snippet;
  /** Optional trigger snippet rendered inside a wrapper. */
  trigger?: Snippet;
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
   * a panel anchored to its trigger. The choice is made when the popover
   * opens. With `focusManagement: 'panel'` the content renders in a modal
   * `Drawer` at its bottom placement, which owns focus, Escape, and dismissal;
   * with `'preserve'` (focus stays on the trigger, as in Combobox) the panel
   * itself docks to the bottom edge and keeps every other behavior. A simple
   * CSS length such as `'640px'`, or `false` to always anchor. Default
   * `'640px'`.
   */
  sheetBelow?: string | false;
  /** Extra class merged onto the portaled scope wrapper. */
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
