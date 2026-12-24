# Collapsible Accessibility

## ARIA Roles and Attributes

The collapsible implementation follows the [WAI-ARIA Disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/).

### Trigger

- Uses a native `<summary>` inside a `<details>`, so Enter and Space activation and tab-order placement come from the browser, with or without script.
- The browser announces whether the `<details>` is open, so the trigger carries no `aria-expanded`.
- Optional `aria-label` override via `triggerAriaLabel` — accepts a static string or a state-aware function (`{ open, disabled } => string`) for cases where the visible trigger content is not the desired accessible name.
- `aria-controls="{base}-panel"` — names the panel. With `lazy` it is emitted only while the panel exists, so it never points to a missing element.
- `id="{base}-header"` — stable ID used by `aria-controls` and internal trigger/panel wiring.
- `disabled` — a `<summary>` has no native `disabled`, so it carries `aria-disabled="true"` and `tabindex="-1"`, takes no pointer events, and refuses activation.

### Panel

- `role="region"` — applied to every open panel, making it a named landmark. Use Collapsible when a single disclosure should be reachable by landmark navigation (e.g., a prominent filter panel or a help section).
- `aria-labelledby="{base}-label"` — associates the panel region with the visible trigger label content so trigger-only `aria-label` overrides do not rename the panel landmark.
- Stays in the DOM while closed, hidden by the closed `<details>`, so find-in-page and a page without script can reach it. With `lazy` it is mounted only while open.

> [!NOTE] Landmark count Every open Collapsible panel becomes a named `region` landmark. On pages with many simultaneously open Collapsibles, landmark navigation lists grow proportionally. If landmark pollution is a concern, use a plain `{#if}` panel or consider whether the `Accordion` pattern (which intentionally omits `role="region"` per the WAI-ARIA APG) better fits the use case.

## Keyboard Interactions

| Key           | Behaviour                                                       |
| ------------- | --------------------------------------------------------------- |
| Tab           | Moves focus to the trigger (in natural tab order).              |
| Shift + Tab   | Moves focus backward.                                           |
| Enter / Space | When focus is on the trigger, toggles the panel open or closed. |

No custom key handlers are implemented for Enter or Space — the browser's native `<summary>` activation handles both.

## Focus Management

- Focus never moves programmatically on open or close. The trigger retains focus after activation, consistent with the ARIA disclosure authoring practice.
- Focus ring styles use `outline` on the trigger. Forced-colors mode uses the `ButtonText` system color so the ring remains visible in Windows High Contrast mode.

## Reduced Motion

The slide is a CSS transition on `::details-content`, switched off under `prefers-reduced-motion: reduce`. A `lazy` panel uses the Svelte `slide` transition, whose duration comes from `useReducedMotion` and is `0ms` under the same preference. The chevron rotation is suppressed in CSS by the same media query.

## Relation to Accordion

Collapsible and AccordionItem solve overlapping but distinct problems.

| Concern | Collapsible | AccordionItem |
| --- | --- | --- |
| Coordination with siblings | None — fully independent | Context-driven; Accordion parent enforces single/multiple mode |
| Panel landmark | `role="region"` + `aria-labelledby` — panel is a named landmark | No `role="region"` — per WAI-ARIA APG, landmark pollution in multi-panel accordions outweighs the benefit |
| Animation | `::details-content` transition; the JS `slide` transition with `lazy` | Instant; no animation |
| `aria-controls` presence | Always, except while a `lazy` panel is unmounted | Always present (panel ID is stable and predictable) |
| Trigger label | String or snippet receiving `{ open, disabled }` | String prop (`title`) |
| State ownership | Internal (`open` bindable) or parent-controlled | Entirely context-driven via `expandedIds` on the Accordion |

These divergences are intentional. Sharing Collapsible's internals inside AccordionItem would require either removing `role="region"` conditionally or adding a mode prop to Collapsible — both would change Collapsible's public API and bleed accordion-specific concerns into a general-purpose primitive. The components are designed to be used together (Accordion composes AccordionItem) but AccordionItem does not compose Collapsible.

**Use Collapsible when:**

- You need to disclose a single optional region (filter panel, help text, advanced options).
- The trigger label reacts to open/closed state (swap "Show" / "Hide").
- The panel should be a named landmark reachable via region navigation.
- You want animated open/close.

**Use Accordion (with AccordionItem) when:**

- You have multiple named sections sharing a parent and opening one may close another.
- Landmark pollution from many simultaneous open regions is a concern.
- You need coordinated single/multiple selection across panels.
