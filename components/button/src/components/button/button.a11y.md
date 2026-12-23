# Button—Accessibility Notes

## Icon-only buttons

Use `iconOnly={true}` for square buttons that show only an icon. The button **must** have an accessible name—either via `aria-label`, `aria-labelledby`, or a non-empty `label` prop (which renders as visually-hidden text).

The dev-mode guard warns when:

- `iconOnly={true}` with no `aria-label`, `aria-labelledby`, or non-empty `label` (no accessible name).
- `iconOnly={true}` with no `leadingIcon`, `trailingIcon`, or `children` (blank square—real UI failure).

`children` is **not** a valid accessible-name source for icon-only buttons because children may be a non-text SVG or other non-text markup. Use `aria-label` or `label` for the name; use `leadingIcon`, `trailingIcon`, or `children` for the visual.

### Accessible-name precedence

1. If `aria-label` (non-empty) or `aria-labelledby` (non-empty) is provided, it becomes the accessible name per the ARIA spec ([accessible name computation](https://www.w3.org/TR/accname-1.2/)). Text content—including a sr-only span—is not considered. Rendering a redundant sr-only span alongside `aria-label` adds invisible DOM noise with no accessible benefit, so the component suppresses it.
2. Otherwise, if `label` is a non-empty string, it is rendered inside a `<span class="cinder-sr-only">`—visually hidden but in the DOM as the accessible name via text content.
3. If neither is present, the dev guard warns; production renders silently (we don't crash apps over a label mistake).

### Icon slots are decorative

`leadingIcon` and `trailingIcon` render inside `<span aria-hidden="true">`. The meaning belongs in the button's accessible name. If an icon must convey meaning (e.g., external-link indicator), put that meaning in `label` or `aria-label` instead.

When `iconOnly={true}`, `children` is also wrapped in an `aria-hidden` span and treated as the visual icon—it is never a name source in this mode.

## Touch targets

Button sizes read the shared `--cinder-control-height-*` scale, so a Button is the same height as an Input, Select, Combobox, MultiSelect, SearchField, or SegmentedControl of the same size:

- `xs`: 24px
- `sm`: 28px, the toolbar size, so it lines up with toolbar SegmentedControl and Chip
- `md` (default): 32px
- `lg`: 40px, for page-level primary actions only; inline actions use `md`

On coarse pointers a pseudo-element extends the default hit region to 44px while the face keeps its visual size. Set `touchFace` to make the face itself at least 44px tall and wide, including for icon-only buttons. Set `touchFace="always"` when the same face is needed on fine pointers. The pseudo-element then stays within the face. Compact header buttons keep the smaller face and extended hit region. Leave room between targets so each can be reached independently.

### Follow-up

A [Playwright](https://playwright.dev/) check for rendered `md`/`lg` heights is tracked as a future task once the playground has browser coverage.

## Loading state

The spinner is a CSS `::after` pseudo-element—not a DOM node. Pseudo-elements are excluded from the accessibility tree per the ARIA specification, so no explicit `aria-hidden` is needed on a spinner element. It leads the label, and a leading icon steps aside for it.

The button's label text (`label` prop or `children`) remains in the DOM throughout the loading state and continues to serve as the accessible name. `aria-busy="true"` communicates the loading state to assistive technology. `aria-disabled` is not set: it says a control is unavailable, and an unavailable submit button needs a visible reason, while a save in flight is only busy. The native `disabled` attribute is not set either: a disabled button drops out of the tab order and loses focus, so the person who pressed Save would be dropped onto the page. The button keeps focus, and the component ignores the press itself: the consumer's `onclick` does not run, and neither a press nor Enter in a field submits the form again. A loading link has no `href` and no tab stop, so it does carry `aria-disabled="true"`.

While loading, the button keeps the width it had at rest, so the row it sits in does not move.

Pass `loadingStatus` (for example `Saving…`) to have a polite status announced while loading. The status is a visually hidden `role="status"` node rendered as a sibling right after the button, never inside it, so it does not become part of the button's accessible name. It is mounted as soon as the prop is given and only filled while `loading`, because a live region that is created already holding text is not reliably announced. Without `loadingStatus` no node is rendered, which keeps a button inside a `ButtonGroup` free of extra siblings.

## Inert buttons

A button that is `aria-disabled="true"` is dimmed, stays in the tab order and ignores the press. Use it, instead of the native `disabled`, for an action that is off for a reason the person can read: point `aria-describedby` at the reason (or wrap the button in a Tooltip that carries it), so a keyboard user who lands on the button hears why it does nothing.

## Forced-colors ([Windows High Contrast](https://learn.microsoft.com/en-us/windows/apps/design/accessibility/high-contrast-themes))

The focus ring uses `outline: var(--cinder-ring-width) solid ButtonText` under `@media (forced-colors: active)`—guaranteed to contrast against the button surface.

`soft` and `soft-danger` variants add `border: 1px solid ButtonBorder` under forced-colors so they remain visually distinct. Verify in Windows High Contrast emulator before shipping.

## Current and toggle buttons

Use `aria-current="true"` for the item that is current in a set. The `secondary`, `soft`, `ghost`, and `ghost-accent` variants use the selected tint. The `soft-danger` and `ghost-danger` variants use the danger tint. These faces keep their tint on hover and draw a ring on keyboard focus. Under forced colors, the current face gets a `ButtonBorder` edge. Use `aria-pressed` for a toggle's on or off state. If both attributes are true, the pressed face takes precedence.

A button that is a toggle carries `aria-pressed="true"` or `"false"` and keeps the same accessible name in both states. While pressed, every variant except `primary` and `danger` (already filled) takes the filled accent face with the accent contrast color. The focus ring keeps the page-coloured gap that filled faces get, and under forced colors the pressed face is `Highlight` on `HighlightText` with a `ButtonBorder` border. The state is not signaled by color alone for assistive technology: `aria-pressed` is what it reads. A disabled pressed button keeps its disabled look.

## Soft variant contrast

`soft` uses `color-mix(in oklch, var(--cinder-accent-solid), transparent 84%)` as the background in light (raised from 88% by the Loupe audit decisions, 2026-12-15; the dark arm is 24% with a label mixed 25% toward white, 5.5:1, from the Loupe audit round two, 2026-12-16), and `soft-danger` uses `var(--cinder-status-danger-background)`. Contrast ratios must be verified mechanically before shipping: compute the resolved hex values via browser devtools Computed panel for both light and dark themes, then run through the [WebAIM contrast checker](https://webaim.org/resources/contrastchecker/). Record the numeric ratios in the PR description. If either theme falls below 4.5:1 for normal text, introduce per-theme `--cinder-accent-soft-background`/`--cinder-accent-soft-text` tokens with explicit values that meet the threshold. (Names follow the CIN-33 rules that `check:token-naming` enforces: no `color.*` namespace and no `bg`/`fg` abbreviations.)

## Variant guidance

- `primary`: high-emphasis action. One per region.
- `soft`: the default. Medium-emphasis, tinted fill, no border: the filled face every action that is not the one primary takes.
- `secondary`: medium-emphasis, outline-flavored (surface fill + border), for a place that asks for the outline by name.
- `soft-danger`: same as soft but uses danger tint. For destructive secondary actions.
- `danger`: high-emphasis destructive action.
- `ghost`: low-emphasis, transparent background.
- `ghost-danger`: low-emphasis destructive action.
- `ghost-accent`: low-emphasis action drawn as accent-coloured text, for an action inside a line of text (Undo, Remove) that is the one thing the line offers. Its label takes the accent text colour, which clears 4.5:1 on the surfaces it sits on.
- `link`: the one action that ends a sentence of state ("Add the key"), drawn as an underlined accent word in the sentence's own type, like `Link underline="always"` beside it. The underline, not the colour alone, says it can be pressed (WCAG 1.4.1). It is still a `<button>`, so it is announced and activated as one; it has no padding, and under a coarse pointer its 44px hit area is a positioned pseudo-element that takes no layout, so the sentence's line is never taller for it.

Icon-only `ghost` and `ghost-danger` buttons keep a subtle resting border/background because there is no visible text label to provide the clickable affordance.
