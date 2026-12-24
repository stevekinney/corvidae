# Accordion Accessibility

## ARIA Roles and Attributes

The accordion implementation follows the [WAI-ARIA Accordion pattern](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/).

### AccordionItem header

- Uses a native `<summary>` inside a `<details>`, with a heading element inside the `<summary>`. Set `headingLevel` on the accordion to place item headings within the page outline. The group defaults to level 3, and an item can override its inherited level with its own `headingLevel`.
- The browser announces whether the `<details>` is open, so the header carries no `aria-expanded`.
- `aria-controls="<generated-panel-id>"` — links the header to its panel by ID. `AccordionItem` always emits it because the panel shell remains in the DOM with a stable, generated ID. The content is in the server HTML while closed; with `lazy` it mounts only while open.
- `id="<generated-header-id>"` — provides a stable ID for the header itself. DOM IDs are generated per component instance, not derived from the public `id` prop, so the same item `id` can safely appear in separate accordions.

### AccordionItem panel

- `id="<generated-panel-id>"` — the stable ID referenced by the header's `aria-controls`. The closed `<details>` hides the panel. The DOM ID is generated per component instance rather than derived from the public `id` prop.
- `role="region"` is intentionally **omitted**. The WAI-ARIA APG notes that applying `role="region"` to every accordion panel pollutes the page's landmark list, making landmark navigation harder for screen reader users.

### Disabled items

- A `<summary>` has no native `disabled`, so the header carries `aria-disabled="true"` and `tabindex="-1"`, takes no pointer events, and refuses activation.

## Keyboard Interactions

| Key | Behaviour |
| --- | --- |
| Tab | Moves focus to the next focusable element (accordion headers are in the natural tab order). |
| Shift + Tab | Moves focus to the previous focusable element. |
| Enter / Space | When focus is on a header, toggles the associated panel open or closed. |
| Home (optional) | Move focus to the first header (not implemented — add if the accordion is very long). |
| End (optional) | Move focus to the last header (not implemented — add if the accordion is very long). |

Arrow-key navigation between accordion headers (as described in the optional ARIA pattern) is intentionally omitted. Browser-native Tab-based navigation is simpler, more predictable, and sufficient for most use cases. Opt-in roving-focus can be layered on if the consumer requires it.

## Focus Management

- Focus is never moved programmatically on open/close. The header retains focus after activating it, which is consistent with the ARIA authoring practice and avoids confusing focus jumps.
- Focus ring styles use an inset outline so the ring stays within the accordion boundary without requiring `overflow: visible`.

## Single vs. Multiple Mode

- In `multiple=false` mode only one panel can be open at a time; the items share one `<details name>`, so this holds without script.
- Collapsing is always allowed (activating an open item's header collapses it), because preventing collapse is a content-dependent choice better left to the consumer's `expandedIds` binding logic.

## Content Guidance

- Header titles should be concise and describe the panel content clearly — they serve as both the visible label and the accessible name for the panel region.
- Avoid nesting interactive elements (buttons, links) inside the title prop. Place interactive content inside the panel (children) instead.
- Do not rely solely on icon colour to communicate expanded/collapsed state; the chevron rotates as a secondary affordance.

## Reduced Motion

The chevron rotation animation is suppressed under `prefers-reduced-motion: reduce` via a CSS media query on `.cinder-accordion-item__chevron`. The panel itself opens without animation.

## Forced-Colors Mode (Windows High Contrast)

The header's focus ring uses `outline` in forced-colors mode to ensure it is visible, since `box-shadow` is suppressed by the browser in this context.
