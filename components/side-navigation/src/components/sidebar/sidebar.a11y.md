# Sidebar — Accessibility Notes

Sidebar is a layout-level navigation container that combines a vertical nav region and an optional footer. On wide viewports it renders inline as a landmark; below the phone breakpoint (639.98px; tablets keep the inline column and its icon rail) the same `<aside>` is a closed `popover`, opened as a drawer.

## Landmark structure

- Outer container is `<aside>` with a required `aria-label` (defaults to "Sidebar").
- The `navigation` snippet renders inside a structural `<div>`, not another landmark. Navigation content owns its landmark and accessible name. The recommended `<SideNavigation ariaLabel="Workspace navigation">` composition therefore produces one navigation landmark alongside the outer complementary landmark, without nesting `<nav>` elements.
- If the page contains more than one `<aside>` or more than one navigation landmark, pass a unique `label` per Sidebar instance. The default "Sidebar" is fine for a single-sidebar page but collides on dashboards with primary + contextual sidebars.
- Open on a phone, once hydrated, the `<aside>` takes `role="dialog"` and `aria-modal="true"` under the same name, with a heading sourced from `label`. The rest of the page is `inert` while it is open, as behind a modal dialog. Closed, or in line, it is a complementary landmark. The navigation snippet keeps ownership of its own landmark and accessible name.

## ARIA attributes

| Prop / source | Attribute on the aside |
| --- | --- |
| `label` (default `'Sidebar'`) | `aria-label` on `<aside>` (and the drawer's `<h2>`) |
| Passing `aria-label` or `aria-labelledby` via rest props | Stripped — the required prop always wins |

`Sidebar.label` does not name navigation content. Pass an accessible name to the component rendered in the `navigation` snippet, such as `SideNavigation.ariaLabel`.

An empty or whitespace-only `label` throws at render time. This is a hard fail because a landmark with no accessible name is worse than no landmark — it gets announced as a duplicate by screen readers without context.

## Collapsed mode

Sidebar publishes a `collapsed` boolean via context. On the inline `<aside>` desktop branch, Sidebar applies a `data-cinder-collapsed` attribute that the stylesheet uses to hide visible text labels in nav children (icon-rail mode). The mobile branch deliberately omits the attribute: there, `collapsed=true` means "drawer closed" rather than "icon-only", and `collapsed=false` means "drawer open". Activating the icon-rail CSS inside an open drawer would cause a one-frame label flash when the consumer flips `collapsed` from `true` to `false` to open the drawer.

**Accessibility-preserving hide.** Visible text labels (`SideNavigationGroup` section headers and `NavigationItem` leaf text) are visually removed without using `display: none`. Element children use the standard visually-hidden technique (`position: absolute; clip: rect(0,0,0,0); ...`); direct text nodes are suppressed by setting the item `font-size` to `0` while restoring icon descendant sizing. The visual presentation is icon-only, but the label text stays in the DOM for accessible-name computation. Decorative chrome (group badge, chevron, disclosed panel) is hidden with `display: none` because it has no accessible name to preserve.

**Consumer guideline.** Every icon inside a collapsible Sidebar should be marked `aria-hidden="true"` so it does not duplicate the accessible name. The text label is what names the element; the icon is decoration.

## Mobile drawer behavior

Below the breakpoint the sidebar starts closed, and `bind:collapsed` reads `true`. The `collapsed` prop maps to drawer state:

- `collapsed=false`: drawer open
- `collapsed=true`: drawer closed

Once hydrated, the open drawer keeps Tab inside it, locks page scrolling, closes on Escape or a press beside the panel, and returns focus to the button that opened it. A click on the page behind does not reach it.

### Wiring the mobile trigger

The page draws the opener, since it usually lives in a top bar outside the sidebar. Give the sidebar an `id` and the button a `popovertarget`, and it opens with or without script:

```svelte
<script lang="ts">
  import { SIDEBAR_MOBILE_MEDIA_QUERY, Sidebar } from '@lostgradient/cinder';
  import { MediaQuery } from 'svelte/reactivity';

  const mobile = new MediaQuery(SIDEBAR_MOBILE_MEDIA_QUERY, false);
</script>

{#if mobile.current}
  <button type="button" popovertarget="primary-sidebar">Menu</button>
{/if}

<Sidebar id="primary-sidebar" label="Workspace">...</Sidebar>
```

The browser reports the button's expanded state itself. `SIDEBAR_MOBILE_MEDIA_QUERY` is the public breakpoint contract for app chrome that needs to appear at the same viewport boundary as Sidebar's drawer. To show the button before hydration, hide it with a stylesheet media query instead of `mobile.current`.

## SSR behavior

The server renders one `<aside popover>` with every link in it. At the default breakpoint a stylesheet keeps it closed on a phone before any script runs; a custom `mobileBreakpoint` brings the same rule in an inline `<style>`. Unhydrated, the `popovertarget` button opens it, Escape or a press beside the panel closes it, and focus is not trapped. A browser without popover support shows the sidebar in line.

`drawerQuery` is read after the page loads, so until then the server's inline column shows.
