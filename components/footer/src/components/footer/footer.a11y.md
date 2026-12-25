# Footer accessibility notes

- Uses native `<footer>` semantics.
- Accepts an optional accessible name via `aria-label`.
- Link groups are rendered with headings and list semantics for clear structure.
- Legal links remain keyboard-accessible anchors in source order.
- Social links are icon-only anchors named by their `label` through `aria-label`; the icon is `aria-hidden`.
- The lines across the top and above the legal row are decoration. `divided={false}` removes them in every mode, forced colors included; the landmark and its navigations are unchanged.
- The `centered` layout draws one `nav`, named by the footer's `label`, in place of the per-group navigations, so the group titles are not announced.
