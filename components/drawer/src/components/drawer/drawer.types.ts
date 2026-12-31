import type { Snippet } from 'svelte';
import type { HTMLDialogAttributes } from 'svelte/elements';
export type DrawerPlacement = 'left' | 'right' | 'bottom';
export type DrawerSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
/**
 * A height a bottom sheet rests at. `peek` is a collapsed bar that shows the sheet's title and live
 * count and opens on tap or drag, `medium` is half the viewport, and `large` is the sheet's full
 * height, 90% of the viewport.
 */
export type DrawerDetent = 'peek' | 'medium' | 'large';
type DrawerComponentProps = {
  /** Whether the drawer is open. Bindable via `bind:open`. */
  open?: boolean;
  /**
   * Edge the drawer slides in from.
   * @default 'right'
   */
  placement?: DrawerPlacement;
  /**
   * Drawer width token for `left`/`right` placements.
   * Ignored for `placement="bottom"`, which spans the viewport up to 48rem, centred above that
   * width so a line of text never runs the width of a desktop screen, and caps its height at
   * 90dvh.
   * `xs` is 280px, the width of a navigation drawer; `sm` is 360px, `md` 448px, `lg` 576px and `xl`
   * 768px.
   * @default 'md'
   */
  size?: DrawerSize;
  /**
   * Accessible name of the X icon close button, for a drawer that is not a generic one, such as "Close
   * navigation" on a sidebar's drawer.
   * @default 'Close drawer'
   */
  closeIconLabel?: string;
  /**
   * Whether to render the built-in close control. A header that sets this to false must offer
   * its own accessible close control.
   * @default true
   */
  closeButtonVisible?: boolean;
  /**
   * Size the body to its content so the footer follows short content. A long body still scrolls
   * above the footer.
   * @default false
   */
  fitContent?: boolean;
  /**
   * Whether the drawer is modal. Modal drawers use the native dialog top layer,
   * backdrop, body scroll lock, and focus trap. Non-modal drawers render as an
   * aside and leave the page interactive.
   * @default true
   */
  modal?: boolean;
  /**
   * Whether a non-modal drawer moves focus into itself when it opens: to an autofocused child,
   * or else its body. Set it for a drawer a button opens as a dialog, so the keyboard lands
   * where the opened content is; leave it off for a panel that opens beside work in progress.
   * Modal drawers always take focus and ignore this prop.
   * @default false
   */
  focusOnOpen?: boolean;
  /**
   * Non-modal panel surface. Use `inset` for a region of the page or `default` for a detail
   * panel beside a master list. Modal drawers ignore this prop.
   * @default 'inset'
   */
  surface?: 'inset' | 'default';
  /** Plain text for a snippet title. Names the drawer and is shown in the hidden heading and sheet peek bar. */
  titleText?: string;
  /**
   * Draws a rule under the header and over the footer while the body scrolls. Set `false` for a
   * drawer with none, where content that scrolls behind the header fades out under it instead.
   * @default true
   */
  divided?: boolean;
  /** Additional class names merged with `.cinder-drawer`. */
  class?: string;
  /**
   * Optional reference to the element that opened the drawer. When supplied,
   * focus returns to this element on close. When omitted, focus restores to
   * the element that held focus before the drawer opened. If neither is still in the page at close
   * (a deleted row), focus goes to the nearest element that was around the opener, such as the row's
   * list. To choose the place yourself, point this at it before closing.
   * An element that is not focusable of its own needs `tabindex="-1"`. In a long list, point it at
   * the next row, so a person carries on where they were. Safari focuses no button on a press; a
   * drawer mounted only as it opens has not seen the press, so pass this there.
   */
  triggerRef?: HTMLElement | null;
  /**
   * Optional id of an element that names the drawer. When supplied, drawer
   * wires `aria-labelledby` to this id and renders no internal heading.
   * Use this when a custom `header` snippet has its own visible heading —
   * supply `ariaLabelledby` pointing to that heading's id so the
   * visible and accessible names stay in sync.
   */
  ariaLabelledby?: string;
  /**
   * Whether a `placement="bottom"` drawer shows the grabber, the small pill above the header that
   * marks it as a sheet. Swipe-to-close is not implemented, so the pill is a visual affordance
   * only, unless the drawer has `detents`: then the grabber is the resize control and always shows.
   * Ignored for `left`/`right` placements.
   *
   * Named `dragHandleVisible` (not `draggable`) to avoid colliding with the native HTML
   * `draggable` attribute on the underlying `<dialog>`.
   * @default true
   */
  dragHandleVisible?: boolean;
  /**
   * Words for the close control. When set, the control is a text button that reads these words
   * ("Close", as on the shared sheets) instead of the X icon, and they are its accessible name.
   * Left out, the control is the X icon named "Close drawer".
   */
  closeLabel?: string | undefined;
  /**
   * The heights a `placement="bottom"` drawer can rest at, from `peek`, `medium` and `large`. Listed
   * in any order, they are used smallest first. With two or more, the grabber becomes a resize
   * control: drag it, press ArrowUp and ArrowDown on it, or tap it, and the sheet snaps to the
   * nearest detent. A single detent fixes the sheet at that height. Left out, the sheet is as tall
   * as its content up to 90% of the viewport. Ignored for `left`/`right` placements.
   */
  detents?: DrawerDetent[];
  /**
   * The detent the sheet rests at, one of `detents`. Bindable via `bind:detent`. Left out, or not
   * one of `detents`, the sheet rests at the smallest detent.
   */
  detent?: DrawerDetent;
  /**
   * A live count the collapsed `peek` bar shows beside the title, such as "12 results". It is a
   * polite live region, so screen readers announce it as it changes. Only the peek bar draws it.
   */
  count?: string;
  /** Custom header. Falls back to a default header that renders `title`. */
  header?: Snippet;
  /** The body. Its children sit 16px apart. The drawer's actions go in `footer`, not here. */
  children: Snippet;
  /** Optional footer (e.g. action buttons). */
  footer?: Snippet;
  /**
   * The primary action of a bottom sheet's header, such as "Apply" or "Done", drawn at the trailing
   * edge. With it, the sheet's default header is a three-column bar: the close control at the start
   * (a text "Cancel" when `closeLabel` says so), the title centred as a small label, and this action
   * at the end. Ignored for `left`/`right` placements and next to a custom `header`.
   */
  action?: Snippet;
  /** Called with the new state when the drawer closes itself. Not called when the parent sets `open`. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Called once a close has fully finished: after the modal drawer's exit
   * transition and unmount, or as soon as a non-modal drawer closes. A
   * consumer that wraps Drawer in its own `{#if}` clears that gate here, so
   * the exit transition plays before the instance is destroyed.
   */
  onExitComplete?: () => void;
};

/** JSON-expressible component props. The runtime also accepts a title snippet. */
type DrawerSchemaProps = DrawerComponentProps & {
  /** Title rendered in the default heading. In Svelte, a title snippet must emit phrasing content and requires `titleText`. */
  title: string;
};

export type DrawerProps = (
  | DrawerSchemaProps
  | (DrawerComponentProps & {
      /** Title rendered in the default heading. The snippet must emit phrasing content. */
      title: Snippet;
      titleText: string;
    })
) &
  Omit<
    HTMLDialogAttributes,
    | 'open'
    | 'class'
    | 'title'
    | 'children'
    | 'aria-labelledby'
    | 'aria-modal'
    | 'role'
    | 'onclose'
    | 'oncancel'
    | 'onclick'
  >;
