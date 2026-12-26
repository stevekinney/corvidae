# SelectableRow accessibility

`SelectableRow` keeps its primary action and trailing controls as siblings. The primary region is either a native `<button>` or `<a>`, so the browser supplies its role, Tab stop, and activation behavior without `role="button"`, `tabindex`, or manual key handlers.

On touch, the row and its primary action are at least 44px tall, including condensed rows without a description. The target takes up space in the list so adjacent rows keep distinct touch areas.

## Keyboard behavior

| Key | Primary button | Primary link |
| --- | --- | --- |
| Tab | Moves through the primary action, then each trailing control in DOM order. | Same. |
| Enter | Activates the primary action. | Follows the link. |
| Space | Activates the primary action. | Scrolls the page, per native link behavior. |

Trailing controls never trigger the primary action because they are not descendants of it. Consumers do not need `stopPropagation()` for Rename, menu, or external-link controls. Do not put another interactive element inside the `leading`, `title`, `description`, or `meta` snippets; those regions are deliberately inside the primary native action.

Trailing controls are always visible and focusable. `SelectableRow` applies no `opacity`, `visibility`, or `:hover` rule to them, and a consumer must not add one: a row action revealed only on hover is invisible on a touch screen and easy to miss by keyboard. When there are too many actions to show, keep at least one visible control, such as a `⋯` menu trigger with an accessible name like "More actions".

Button rows expose `aria-pressed` from `selected` by default. Use `selectedState="current"` when a button row represents the current item in a set; selected rows then expose `aria-current` using `currentValue` (default `"true"`) and omit `aria-pressed`. Linked rows always expose `aria-current` from `selected` and `currentValue`; pass `currentValue="page"` when the link represents the current page. Use a linked row only when the primary action really navigates.

A selected row carries a tint and, by default, an accent bar at its inline start. `selectedIndicator="tint"` draws the tint alone, for a list whose open row is also shown beside it. Under forced colors the tint is lost, so a selected row keeps a `Highlight` outline, and a tinted one adds a `Highlight` border that stays while the focus ring is on the row. The selected state is exposed to assistive technology the same way for both.

`opensDetail` ends the row in an arrow while its `ListDetail` shows one pane at a time. The arrow is hidden from assistive technology and sits inside the primary action, so pressing it presses the row. It adds nothing to the row's name.

Choose `ActionRow` when the whole row is one button and its trailing content is non-interactive. Choose `StackedListItem` when the row is mostly static and only its title links. Choose `SelectableRow` when the full main body must activate while sibling trailing controls remain independent.
