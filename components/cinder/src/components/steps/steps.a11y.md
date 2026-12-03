# Steps — Accessibility Notes

## Why `<nav>` + `<ol>`, not `role="progressbar"`

A wizard step indicator is a **navigational summary** of where the user is in a discrete sequence. `role="progressbar"` is defined in ARIA as a meter — a quantitative value between numeric bounds. Applying it to a step indicator is incorrect for two reasons:

1. There is no meaningful numeric value (what is "55%" of "step 2 of 4"?).
2. Screen readers announce `progressbar` with a computed percentage derived from `aria-valuenow / aria-valuemax`, which is nonsensical for discrete labeled steps.

The correct structure is a `<nav>` landmark wrapping an `<ol>`. This gives users:

- A named navigation landmark (`aria-label` on `<nav>`) they can jump to directly.
- Ordered list semantics ("item 1 of 4", "item 2 of 4") that convey sequence.
- No percentage fabrication.

## `aria-current="step"`

The active step is marked with `aria-current="step"` on its `<li>`. This is one of the spec-defined tokens for `aria-current` alongside `page`, `location`, `date`, `time`, and `true`. Screen readers announce it as "current step" or equivalent, conveying the user's position without requiring an additional visually-hidden label.

`aria-current` is applied to the `<li>` (the semantic step entity), not to a child `<span>`.

## Visually-hidden completion text

The marker element (`<span class="cinder-steps__marker">`) is `aria-hidden="true"`. It is purely decorative — the checkmark icon and step number carry no semantic weight themselves.

Completed steps render a visually-hidden `<span class="cinder-steps__sr-only">` **inside `.cinder-steps__body`**, before the label. A separate visually-hidden whitespace separator follows that span so the caller-provided `completedLabel` remains verbatim while the announcement still has a word boundary. This produces the announcement:

> "Completed Set up profile Tell us about yourself"

The `completedLabel` prop (default `'Completed'`) lets consuming teams localize or override this text without forking the component.

The stepper-only `skipped` state keeps the numeric marker and uses the same hidden-text placement with `skippedLabel` (default `'Skipped'`).

**Current step:** state is conveyed solely by `aria-current="step"` on the `<li>`. No additional visually-hidden text is added to avoid duplicate announcements.

**Upcoming steps:** no state text — the visible label alone is sufficient.

## State label contract

The `completedLabel` and `skippedLabel` prop values are rendered verbatim with no punctuation added by the component. If the caller wants a trailing comma for pause cuing (e.g., "Completed, Set up profile"), they should pass `completedLabel="Completed,"`.

## Default `label` value

The wrapping `<nav>` defaults to `aria-label="Progress"`. Callers on pages with multiple navigation regions should pass a distinct `label` (e.g., `label="Checkout steps"`) to differentiate the landmark from breadcrumbs, primary navigation, and pagination.

## Marker contrast and forced-colors

Completed step markers use `background: var(--cinder-accent-solid)` with `color: var(--cinder-accent-contrast)`. The `--cinder-accent-contrast` token is defined in `tokens-base.css` as a `light-dark()` value that maintains 4.5:1 contrast ratio in both light and dark themes.

The current-step marker uses a `box-shadow` ring. In Windows High Contrast Mode (`forced-colors: active`), `box-shadow` is suppressed by the browser. The CSS includes a `@media (forced-colors: active)` block that restores the ring as a `ButtonText`-colored `outline`.

## Touch targets

The step markers (24px × 24px) are display elements. Touch target minimums (WCAG 2.5.5 / 2.5.8) apply to the link or button of a step that has `href` or `onclick`, not to a static step.

## Keyboard interaction

A step with `href` is an `<a>`, and a step with only `onclick` is a `<button type="button">`. Each is reached with Tab, activated as a native link or button is, and draws a focus ring. For the current step, `aria-current="step"` sits on that link or button instead of the `<li>`. A step with neither is not focusable.

## Compact narrow layout

With `narrowLayout="compact"`, a stepper 32rem wide or narrower shows markers in a row and one visible label.

- Every label and description is clipped from view, not removed, so each step keeps the same accessible name as in the wide layout.
- The line below the row repeats the current step's label for sighted readers and is `aria-hidden`, so it is announced once, by the step itself.
- An interactive step's link or button covers its marker and is the target: drawn 2rem across where the column allows, and never under 1.5rem (the WCAG 2.5.8 minimum). On a coarse pointer the hit area extends to `--cinder-touch-target-min`, or to the column's width if that is narrower.
- Sighted users see no label for the other steps before following them. Where that matters, keep the stacked layout.

## Checklist and status variants

The `checklist` and `status` variants are not navigation, so they do not use `<nav>`.

- `checklist` renders a `<section>` named by its heading (`aria-labelledby`), or by `label` when it has no heading. The rows stay an ordered list, and a done step announces `completedLabel` before its label. The action snippet sits beside the body and stays outside the step's name.
- `status` renders a `<div role="status">` named by `label`. The decorative marks are hidden from assistive technology. Each row prefixes its label with `completedLabel`, `currentLabel`, `pendingLabel`, or `unknownLabel`. Because the region is a polite live region with the default atomic behavior, a change to one step announces the whole list in order. The spinner is a CSS ring driven by `--cinder-duration-spin`, which the reduced-motion rules set to zero.

In both variants, an `unknown` step shows a neutral dashed ring whose border uses `currentColor` in forced colors. Its visually hidden prefix comes from `unknownLabel` and defaults to "Outcome unknown". When the first unfinished step is unknown, the list has no spinner or `aria-current` step.

State is carried by the written state, the check glyph and the marker shape, never by color alone.
