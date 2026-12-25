# Navigation Accessibility

## Landmark Labeling

`Navigation` renders a `<nav>` landmark. The accessible name is set via the `label` prop, which defaults to `"Main navigation"`. Pages with more than one `<nav>` landmark must pass distinct values so screen reader users can distinguish them when jumping between landmarks.

The `label` prop always wins over any `aria-label` passed via rest props. The rest `aria-label` is stripped before spreading to prevent silent collisions.

## Mobile Toggle Contract

When a `menuToggle` snippet is provided, the component injects a `NavigationToggleAttributes` object into the snippet as its parameter:

```ts
type NavigationToggleAttributes = {
  'aria-expanded'?: 'true' | 'false'; // client only
  'aria-controls': string; // the id of the collapsible items region
  popovertarget?: string; // the same id: the browser opens the menu with no script
  onclick?: (event: MouseEvent) => void; // omitted during SSR
  onkeydown?: (event: KeyboardEvent) => void;
};
```

The consumer is responsible for:

1. Spreading these attributes onto a native `<button>` element.
2. Giving the button a meaningful accessible name via `aria-label` (e.g., `"Open menu"` / `"Close menu"`) or visible text.

`aria-expanded` reflects `mobileMenuOpen`. `aria-controls` points at the items region's `id` so assistive technologies can identify the controlled region. The component manages both values internally.

## Before Hydration, or With No Script

The collapsed items region is a native popover (`popover="auto"`), and the server HTML puts `popovertarget` on the toggle. A button therefore opens and closes the menu, Escape and a press outside close it, and focus moves from the toggle into it, all with no script. The server HTML writes no `aria-expanded`, because the browser reports a popover's expanded state itself. A browser with no popover support draws the links in line and hides the toggle. A wide bar shows the same element in line without opening it.

## Keyboard Interactions

| Key | Behavior |
| --- | --- |
| Tab | Moves focus through sequentially focusable items and actions in DOM order; enabled controls with `tabindex="-1"` are excluded. |
| Escape | Closes the mobile menu when open, regardless of where focus is on the page. |

### Escape ownership (CIN-428)

Escape is owned by the shared overlay escape stack (see `OVERLAY-POLICY.md`), not a listener scoped to the `<nav>` element. While the mobile panel is open, `Navigation` is the top-most entry on that stack, and a window-level Escape dismisses the panel regardless of where focus currently is — including outside the navbar entirely. This matches every other escape-stack overlay in Cinder (Dropdown, Popover, Combobox, etc.) and lets a top-layer overlay elsewhere on the page take priority: if another overlay opened after the mobile panel, it sits above the panel on the stack and Escape dismisses it first.

### Cooperative Escape semantics

If a component inside the navbar (a search field, combobox, or nested disclosure) calls `event.preventDefault()` on a keydown event, the menu's Escape handler is skipped. This lets nested interactive widgets own their own Escape behavior without fighting the navbar's dismiss logic.

Consumer `onkeydown` handlers passed via rest props are also respected: the consumer handler runs _first_, and if it calls `preventDefault()`, the internal close is cancelled.

## Focus Return

When the user presses Escape to close the menu, focus is returned to the toggle button that opened it. When the mobile menu closes after item activation, focus also moves back to the toggle before the items region is hidden. Controlled menus that start open use the rendered toggle button as the fallback focus target.

This focus-return guarantee requires that, on the client, the consumer's `menuToggle` snippet spreads `toggleAttributes.onclick` onto a native `<button>` element so `event.currentTarget` is a real focusable DOM element.

If a consumer wraps the toggle in a custom component without ensuring the native button receives `onclick` directly, Escape still closes the menu but focus does not move. This is a documented degradation, not a bug.

## Disclosure, Not Modal

`Navigation` implements the ARIA disclosure pattern. The mobile items panel is not a modal:

- There is no focus trap. Tab order continues naturally from the toggle, through the items, to the actions, and off the navbar.
- A press outside the open menu closes it, which the native popover does itself. Another `popover="auto"` opened outside the menu closes it too.

## Route-Change Auto-Close

When a top navigation bar is in its collapsed mobile layout, activating an enabled navigation item closes the menu automatically unless the click event has been cancelled with `event.preventDefault()`. This includes click, Enter, and Space activation because keyboard activation dispatches a click on the focused item.

Use `preventDefault()` from an item click handler or a bar-level `onclick` handler when navigation is guarded, delayed, or handled by local state and the menu should remain open.

The component has no router dependency. Consumers using a client-side router ([SvelteKit](https://kit.svelte.dev), etc.) can still subscribe to route-change events and set `bind:mobileMenuOpen` to `false` when the route changes. Example:

```svelte
<script>
  import { page } from '$app/state';
  let mobileMenuOpen = $state(false);

  $effect(() => {
    // Close the menu on every navigation.
    page.url;
    mobileMenuOpen = false;
  });
</script>

<Navigation bind:mobileMenuOpen>
  {#snippet menuToggle(attrs)}
    <button {...attrs} aria-label="Open menu">Menu</button>
  {/snippet}
  ...
</Navigation>
```

## Hosting a MegaMenu

A MegaMenu in the `items` snippet is a nested labelled `nav` landmark, so give it a distinct `label` such as `Products`, never the default `Main navigation`. Pick its `viewportPlacement` from the `variant` the bar supplies: `overlay` on the desktop bar, `inline` inside the collapsed mobile panel. Its disclosure model is unchanged. In the desktop layout Escape closes an open MegaMenu panel first, because the trigger handler calls `preventDefault()` and the bar's cooperative Escape rule then skips. The collapsed menu behaves the same way: the first Escape closes an open MegaMenu panel, and the next closes the mobile menu and returns focus to the toggle. MegaMenu links do not carry `data-cinder-navigation-item`, so close the mobile menu from an `onclick` on the MegaMenu when an unmodified link is clicked.

## Visibility and Focus Tree

The items panel uses `visibility: hidden` (not `display: none` or `inert`) when closed. `visibility: hidden` removes the panel and its children from the accessibility tree immediately when the menu closes, without waiting for the CSS transition to complete. This means:

- Hidden items cannot receive focus.
- Screen readers do not announce hidden items.
- The transition affects only the opening animation; closing is visually instant (which is intentional—accessibility wins over the close animation).

## Reduced Motion

When `prefers-reduced-motion: reduce` is active, all panel transitions are disabled. The panel still opens and closes; it simply does not animate.

## Forced Colors (High Contrast Mode)

The mobile items panel retains a visible `border-bottom` using the `CanvasText` system color in Forced Colors Mode, ensuring the panel boundary remains visible without relying on `box-shadow` or `background-color` (both of which are overridden by the forced color palette).

## Actions Outside the Panel

The `actions` snippet renders _outside_ the collapsible panel by design. Primary action buttons (sign-in, CTAs) remain visible even when the menu is closed. Sites whose actions are numerous or large can place them inside the `items` snippet instead—the component does not enforce a single layout.
