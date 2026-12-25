# Drawer — Accessibility Notes

See also: [`_internal/OVERLAY-POLICY.md`](../../../../foundation/src/_internal/OVERLAY-POLICY.md)

## Role and ARIA attributes

The `<dialog>` element carries an implicit `role="dialog"`. Drawer sets `aria-modal="true"` explicitly because some screen readers do not infer modality from `showModal()` alone.

When `modal={false}`, Drawer renders an `<aside>` instead of a native dialog. The non-modal drawer omits `aria-modal`, does not lock body scroll, does not render a backdrop, and does not attach the focus trap. It still registers with the shared Escape stack while open so Escape ordering remains deterministic with other overlays. A non-modal drawer leaves focus where it was by default; `focusOnOpen` moves focus to an autofocused child or the body when it opens, for a drawer a button opens as a dialog, and focus still returns to the trigger when it closes.

`aria-labelledby` is always set on the dialog. Which element it points to depends on the `header` and `ariaLabelledby` props:

| Props supplied | `aria-labelledby` points to |
| --- | --- |
| Neither `header` nor `ariaLabelledby` | The `<h2>` rendered inside the default header |
| `header` only | A visually-hidden `<h2 class="cinder-sr-only">` rendered by the drawer |
| `header` + `ariaLabelledby="some-id"` | The consumer-supplied id |

A snippet `title` must emit phrasing content and requires `titleText`. The plain text names the default heading, supplies the text of the hidden heading when one is needed, and appears in the peek bar.

**Consumer guideline**: If your custom `header` snippet renders its own visible heading, pass `ariaLabelledby` pointing to that heading's `id`. This ensures the accessible name matches what sighted users see and prevents a hidden duplicate being announced.

## Rules under the header and over the footer

The rules are decoration and carry no meaning for assistive technology. `divided={false}` removes them in every mode, forced colors included, where the body's start fade is not drawn either. The heading still names the dialog and a body that scrolls stays a tab stop with its focus ring.

## Keyboard interactions

| Key | Action |
| --- | --- |
| `Tab` | Move focus forward through interactive elements inside the drawer |
| `Shift+Tab` | Move focus backward |
| `Escape` | Close the drawer |
| Close button click / activation | Close the drawer |
| `ArrowUp` / `ArrowDown` on the grabber | Step to the next larger / smaller detent (a sheet with two or more `detents`) |
| `Home` / `End` on the grabber | Jump to the smallest / largest detent |
| `Enter` / `Space` on the grabber or the peek bar | Step to the next larger detent; from the largest, the grabber wraps to the smallest |

The native `<dialog showModal()>` plus the shared focus-trap attachment provide Tab containment for modal drawers. Non-modal drawers do not trap Tab, so focus can move between the drawer and the page.

When a custom header sets `closeButtonVisible={false}`, give its close button an accessible name and make it keyboard operable. Escape and backdrop dismissal still work in a modal drawer.

`fitContent` keeps footer actions next to short content. When long content scrolls, keep the body's keyboard focus ring visible so users can locate the region they can scroll.

A non-modal side panel uses `surface="inset"` by default to mark it as a region of the page. Use `surface="default"` for a detail panel beside a master list. The surface choice changes the panel and fade colors. Modal drawers ignore the prop.

## Focus management

- **Capture on open**: `captureFocus()` records the element that held focus before the drawer opened.
- **Initial focus on open**: Focus is moved to the body container (`tabindex="-1"`, outline suppressed for programmatic focus) unless a child element carries `[autofocus]`. This avoids landing initial focus on the close button and gives screen-reader users a contextually appropriate starting point.
- **Scrolling body is a tab stop**: While the body's content overflows it, the body is in the tab order (`tabindex="0"`), so a sheet of rows with nothing focusable in them can still be scrolled with the arrow keys (WCAG 2.1.1). Keyboard focus on it paints the inset ring. While the content fits, it returns to `tabindex="-1"`.
- **Recovery when the focused control is removed**: A modal drawer passes its body container as the focus trap's `recoveryFocus`, as Modal does. When the control that holds focus leaves the DOM while the drawer is open (a "Refresh" button that starts a reload and unmounts), focus moves to the body container instead of dropping to `<body>` behind the drawer. A removal while focus sits on another control moves nothing.
- **Restore on close**: All close paths (close button, backdrop click, ESC, programmatic `open = false`, component unmount) restore focus to the element identified by `triggerRef` if provided, otherwise to the captured focus element.
- **`triggerRef` precedence**: When both `triggerRef` and a captured focus element are available, `triggerRef` always wins. This precedence holds on unmount-while-open as well.

## Scroll lock

Modal drawer body scroll is locked via the counted `lockBodyScroll()` helper from `overlay.ts`. The count is shared across all Cinder overlays, so a modal opened on top of an open drawer does not prematurely restore scroll when only the modal closes. Non-modal drawers skip this lock.

Scroll lock is released on every close path, including component unmount while open.

## Backdrop click

The `<dialog>` element fills the viewport (not the panel itself), so any pointer event outside the visible panel reliably lands on the dialog element. Drawer checks `event.target === dialogElement` and closes when true.

## Touch targets

The close button and the drag handle both meet the WCAG 2.5.5 minimum 44×44 CSS pixel target size at every breakpoint. The close button is sized 2.75rem × 2.75rem; the drag handle container has `min-height` at the 44px touch-target token and spans the full panel width, even though the visible pill inside it is smaller for visual restraint.

## Drag handle (bottom placement)

When `dragHandleVisible={true}` and `placement="bottom"`, a decorative drag handle renders above the header. The handle is marked `aria-hidden="true"` because it carries no semantic information beyond its visual affordance — the same close paths (close button, backdrop, ESC) remain the keyboard-accessible ways to dismiss the drawer.

The prop is named `dragHandleVisible` (not `draggable`) to avoid colliding with the native HTML `draggable` attribute on the underlying `<dialog>`.

### Detents

With two or more `detents` the grabber stops being decorative. It becomes a focusable `role="separator"` with `aria-orientation="horizontal"`, the WAI-ARIA window splitter: `aria-valuemin` is 0, `aria-valuemax` is the last detent's index, `aria-valuenow` is the current detent's index, and `aria-valuetext` names it ("Collapsed", "Half height" or "Full height"). It is named "Resize sheet", it takes the standard focus ring, and it keeps the 44px band. Dragging the grabber moves the sheet with the pointer (the pointer is captured, so the drag survives leaving the band) and snaps to the nearest detent on release; a pointer that moves less than a few pixels is a tap. The keyboard path above reaches every detent without a pointer.

The collapsed `peek` detent shows one bar: a button (when the sheet can resize) holding the title and the `count`. The count is a polite live region, so a change is announced without moving focus. The header, body and footer are `display: none` while the sheet peeks, but the title element stays in the dialog and keeps naming it through `aria-labelledby`. Opening the sheet from the peek bar moves focus to the grabber, because the bar unmounts as the sheet opens.

Swipe-to-close gesture support is not implemented. The drag only resizes between detents, and the close paths above are unchanged. Without `detents`, the `dragHandleVisible` prop only controls visibility of the decorative handle, and the cursor is intentionally `default` rather than `grab` so pointer users are not given a false affordance. With `detents` the handle is the resize control, always shows, and takes the `grab` cursor.

## Reduced motion

Open and close transitions are gated by `@media (prefers-reduced-motion: no-preference)`. Under `prefers-reduced-motion: reduce`, both the panel and native backdrop disable transitions and close immediately after the deterministic cleanup path runs.

## SSR — drawer is a client-only overlay

Drawer renders empty markup during server-side rendering regardless of the `open` prop value. This is the [OVERLAY-POLICY](../../../../foundation/src/_internal/OVERLAY-POLICY.md)-mandated contract for all Cinder overlays. An initially-open drawer paints one frame after client hydration.

If first-paint overlay content is required (e.g., a server-rendered page that should open a drawer immediately), render the panel content inline (outside the drawer) during SSR and migrate to the drawer component once hydrated.

## Native focus trap coverage

Drawer's unit tests assert event ordering and state transitions. They do not assert browser-level Tab cycling or screen-reader announcement behavior — those require a real browser and are verified manually in the playground. If the project adds Playwright browser tests in a future phase, drawer should be covered there.

## Stacked overlays

Drawer participates in the Cinder escape stack by pushing a no-op handler on open (presence marker for the stack). In v1, the escape stack does not prevent native `<dialog>` from closing when ESC is pressed while a non-dialog overlay is stacked on top. Closing both the popover and the drawer is the documented v1 behavior.

The `inert` attribute is not set on sibling content manually — native `showModal()` makes the rest of the document inert from the platform's perspective.
