# EmptyState accessibility

## Pattern

EmptyState communicates status or supporting context. Keep the message text concise, and choose the surrounding live-region behavior based on whether the condition is immediate, persistent, or purely informational.

Purpose: Centered placeholder with optional icon, title, description, and call-to-action for views that have no data to render.

## Use when

- Communicating that a list, table, or workspace has no items yet and suggesting a next step.
- Replacing a primary content region after a filter or search returns no results.
- Confirming that all work is finished with the done kind, or that a filter hid every item with the filtered kind.
- Saying that a thing doesn't exist with the not-found kind, or that a recoverable condition blocks the view with the blocked kind.

## Avoid when

- Indicating that data is still loading — use skeleton or spinner instead.
- Reporting a transient error — use alert, banner, or toast-region.

## Kinds

The root is a `role="group"` named by its title, whatever the `kind`. The kind is conveyed by the title and description text, never by the disc color alone, so write the title to say why the view is empty ("No runs match", "Inbox zero"). The icon sits in an `aria-hidden` wrapper and is decorative. An `illustration` does too, so never put the only statement of what is missing in the picture.

The `filtered` kind renders a real `<button>` named "Clear filters" (or `clearFiltersLabel`) before any `action` content. Every kind renders its `action` snippet, so a `done` state can carry a secondary button such as "See past decisions"; the `actions` are always drawn as buttons, and the caller owns the semantics of anything it passes in the `action` snippet. A state with no action has no action region, so there is no control to reach. Children, the supporting content under the action, render in a plain block after it with no role of their own, so a list or a line there keeps its own semantics and reads after the action in document order. The default glyphs (funnel, check, magnifying glass, warning triangle) are decorative and aria-hidden, as is a passed `icon`.

The disc tints are `--cinder-accent-background` with `--cinder-accent-text` (first use), `--cinder-status-success-background` with `--cinder-status-success-text` (done), `--cinder-status-warning-background` with `--cinder-status-warning-text` (blocked) and the neutral inset surface with `--cinder-text-muted` (filtered and not found); each is an existing contrast-checked pairing.

## Keyboard and focus

Keyboard behavior follows the rendered native elements and any ARIA pattern documented by the component. Avoid adding handlers that change focus order without a matching visible and programmatic state update.

Keep focus indicators visible. If you wrap or restyle EmptyState, verify the focused element remains visually apparent in default and forced-colors modes.

An action in `actions` with a `key` keeps focus while its key stays, even when the actions change places. When a focused action goes away, the empty state takes focus, and is focusable only until focus leaves it, so no other action takes its place under the focus. Without a `key` a button is tied to its position, so key any list that can change.

## Names, roles, and state

Use the public props and documented examples to provide accessible names, descriptions, current state, disabled state, selection state, or value text. Do not rely on color, icon shape, placeholder text, or layout position as the only way to communicate meaning.

When EmptyState accepts snippets or arbitrary children, the caller owns the semantics inside those children. Prefer native elements first, and add ARIA only when it matches the rendered behavior.

## Verification

- Render EmptyState in the playground or a focused test fixture.
- Navigate the component with keyboard only.
- Inspect the accessible name, role, and state in browser accessibility tools.
- Check forced-colors mode when the component adds borders, focus rings, selected state, or status color.

Related components: `skeleton`, `spinner`.
