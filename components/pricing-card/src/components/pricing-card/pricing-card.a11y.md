# PricingCard accessibility

## Pattern

PricingCard presents structured data. Preserve the component's semantic roles, row or item labels, and ordering so assistive technology can announce the same relationships that are visible on screen.

Purpose: Presents a single pricing plan with its name, price, feature list, and a call-to-action button.

## Use when

- Letting users compare and select subscription tiers or product plans.
- Highlighting one tier as selected or recommended in a pricing comparison.

## Avoid when

- Showing generic grouped content without a distinct price or CTA — use card instead.
- Displaying a single key metric in isolation — use stat or statistic-group instead.

## Keyboard and focus

Keyboard behavior follows the rendered native elements and any ARIA pattern documented by the component. Avoid adding handlers that change focus order without a matching visible and programmatic state update.

Keep focus indicators visible. If you wrap or restyle PricingCard, verify the focused element remains visually apparent in default and forced-colors modes.

## Names, roles, and state

Use the public props and documented examples to provide accessible names, descriptions, current state, disabled state, selection state, or value text. Do not rely on color, icon shape, placeholder text, or layout position as the only way to communicate meaning.

`featured` is a recommendation, not a state: it sets `data-cinder-featured` and shows a text badge ("Most popular" by default), so the cue is never colour alone, and it sets no `aria-current`. Only `selected` marks the visitor's current plan with `aria-current="true"`. The `period` is plain text after the price, so "$15" and "/month" read together.

With `formAction` the call to action is a native submit button in a form that posts, so it works without JavaScript and sends on Enter or Space. Once hydrated, a press while the form is being sent does nothing: the button stays focusable, carries `aria-busy`, and a status region beside it reads `loadingStatus` ("Submitting…" by default). The browser's back button restores a usable button.

When PricingCard accepts snippets or arbitrary children, the caller owns the semantics inside those children. Prefer native elements first, and add ARIA only when it matches the rendered behavior.

## Verification

- Render PricingCard in the playground or a focused test fixture.
- Navigate the component with keyboard only.
- Inspect the accessible name, role, and state in browser accessibility tools.
- Check forced-colors mode when the component adds borders, focus rings, selected state, or status color.

Related components: `card`, `button`, `statistic`, `statistic-group`.
