# Breadcrumbs accessibility

## Pattern

Breadcrumbs helps users move through destinations or hierarchy. Keep link text and selected/current state accurate so keyboard and assistive-technology users get the same location cues as sighted pointer users.

Purpose: Hierarchical wayfinding trail showing the ancestor path of the current page with the final entry marked as aria-current.

## Use when

- Surfacing where the user sits inside a deep, nested hierarchy.
- Letting the user jump back to any ancestor view in one click.

## Avoid when

- Switching between sibling sections at the same level — use navigation-bar or tabs.
- Showing an ordered task progression — use steps instead.

## Keyboard and focus

The browser tab order should follow visual order. Use current/selected state only for the destination or item that is actually current.

Keep focus indicators visible. If you wrap or restyle Breadcrumbs, verify the focused element remains visually apparent in default and forced-colors modes.

## Names, roles, and state

Use the public props and documented examples to provide accessible names, descriptions, current state, disabled state, selection state, or value text. Do not rely on color, icon shape, placeholder text, or layout position as the only way to communicate meaning.

When Breadcrumbs accepts snippets or arbitrary children, the caller owns the semantics inside those children. Prefer native elements first, and add ARIA only when it matches the rendered behavior.

## Phone form and popover

- `phoneLayout="inline"` keeps the phone trail on one line. `phoneLayout="stacked"` places the back link on its own line above the current page and keeps the same reading and focus order.
- `monospace: true` changes how an item's label is drawn. Use a label that makes sense when read aloud, including when it becomes the back link's name or is repeated in a popover.
- Crumb links answer a press across a 44px-tall target on a coarse pointer. The extra hit area takes no layout space.
- Below `collapseBelow` the trail is a link named "Back to {parent}" followed by the current page; the current page keeps `aria-current="page"`. Both forms are in the server HTML and CSS chooses one on the first paint. The form that is not shown is `display: none`, not visually hidden, so assistive technology meets one form at a time: one navigation landmark, one back link or one list of ancestors, and one current page.
- A current page with a `popover` is a `button` that keeps `aria-current="page"`, and Popover gives it `aria-expanded` and `aria-haspopup="dialog"`. Its label truncates visually, but the full text is its accessible name and the popover's content.
- That button paints a medium Button's height (32px), so it matches a search field or an icon button beside it in a bar. Under a coarse pointer it answers a press 44px tall: a positioned pseudo-element that takes no layout space extends its hit area, and the trail makes room for it inside its own clip. A fine pointer draws and hits it at 32px.

## Verification

- Render Breadcrumbs in the playground or a focused test fixture.
- Navigate the component with keyboard only.
- Inspect the accessible name, role, and state in browser accessibility tools.
- Check forced-colors mode when the component adds borders, focus rings, selected state, or status color.

Related components: `navigation-bar`, `side-navigation`, `steps`.
