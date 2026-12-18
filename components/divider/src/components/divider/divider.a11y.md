# Divider accessibility

## Pattern

Divider affects structure rather than meaning. Use it without removing headings, landmarks, labels, or reading order from the content it contains.

Purpose: Thin decorative or semantic separator between content regions, with optional vertical orientation and tonal variants.

## Use when

- Visually separating sections of a card, list, or toolbar without adding heading-level structure.
- Splitting a row of inline controls (e.g. a button-group toolbar) with a vertical rule.
- Labelling a break (such as a date) or placing an inline action such as Add in the line, via children.

## Avoid when

- The split between sections deserves a heading — use section-heading instead.
- Wrapping the entire viewport edge — use surface or a hand-rolled page scaffold instead.

## Keyboard and focus

Keyboard behavior follows the rendered native elements and any ARIA pattern documented by the component. Avoid adding handlers that change focus order without a matching visible and programmatic state update.

Keep focus indicators visible. If you wrap or restyle Divider, verify the focused element remains visually apparent in default and forced-colors modes.

## Names, roles, and state

Use the public props and documented examples to provide accessible names, descriptions, current state, disabled state, selection state, or value text. Do not rely on color, icon shape, placeholder text, or layout position as the only way to communicate meaning.

When Divider accepts snippets or arbitrary children, the caller owns the semantics inside those children. Prefer native elements first, and add ARIA only when it matches the rendered behavior.

## Divider with content

Pass `children` to draw a label or a Button in a horizontal line. A `role="separator"` element's children are presentational in the accessibility tree, which would hide the label or button, so a divider with content renders a wrapper that is not a separator: it has no role and no `aria-hidden`. The two line segments are `aria-hidden` decoration, and the content sits between them, fully accessible.

- `decorative` has no effect when `children` is present, because labelled content is structure users should perceive.
- The caller owns the semantics of the content. A label is plain text, not a heading: use section-heading when the split deserves a heading.
- A vertical divider ignores `children` and renders exactly as it does without them.
- In forced-colors mode the line segments draw in `CanvasText`.
- `labelAlign` is logical, so `start` and `end` flip in right-to-left layouts.

## Verification

- Render Divider in the playground or a focused test fixture.
- Navigate the component with keyboard only.
- Inspect the accessible name, role, and state in browser accessibility tools.
- Check forced-colors mode when the component adds borders, focus rings, selected state, or status color.

Related components: `surface`, `section-heading`.
