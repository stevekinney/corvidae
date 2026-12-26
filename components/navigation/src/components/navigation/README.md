# Navigation

Top-level navigation bar for primary site or app destinations. Use `placement="top"` for header navigation and `placement="bottom"` for a mobile tab-bar composition.

## Usage

```svelte
<script lang="ts">
  import { Navigation } from '@lostgradient/cinder';
  import { NavigationItem } from '@lostgradient/cinder';
</script>

<Navigation>
  {#snippet items({ variant })}
    <NavigationItem {variant} href="/home" active>Home</NavigationItem>
    <NavigationItem {variant} href="/settings">Settings</NavigationItem>
  {/snippet}
</Navigation>
```

Cinder's `icons` subpath also exports an icon named `Navigation`. A file that uses both imports the icon under another name, as `{ Navigation as NavigationIcon }`.

Bottom placement keeps the same link semantics and leaves viewport pinning to the app shell. A bottom bar is counted as a docked bar, as a [`DockedActionBar`](../../../../docked-action-bar/src/components/docked-action-bar/README.md) is, so a bottom [`ToastRegion`](../../../../toast-region/src/components/toast-region/README.md) sits above its tabs instead of over them, and above a docked bar stacked on the tabs:

```svelte
<div style="position: sticky; bottom: 0;">
  <Navigation placement="bottom" labelsVisible="active">
    {#snippet items({ variant })}
      <NavigationItem {variant} href="/home" active>
        {#snippet icon()}<House class="cinder-icon-md" />{/snippet}
        Home
      </NavigationItem>
      <NavigationItem {variant} href="/settings">
        {#snippet icon()}<Settings class="cinder-icon-md" />{/snippet}
        Settings
      </NavigationItem>
    {/snippet}
  </Navigation>
</div>
```

Each tab takes an `icon` snippet (import the glyphs from `@lostgradient/cinder`, for example `House` and `Settings`), which `NavigationItem` draws above the label and wraps, with the label, in the `[data-cinder-navigation-label]` element that `labelsVisible` hides. The current tab is an accent-coloured icon and label with no fill and no top border.

When a top navigation bar collapses behind a `menuToggle`, activating an enabled navigation item closes the mobile menu and returns focus to the toggle. Item or bar-level click handlers can call `event.preventDefault()` to keep the menu open for guarded navigation, local state changes, or custom routing.

The menu needs no script to open: the items region is a native popover and the toggle's attributes carry `popovertarget`, so spread them all onto a native `<button>` (or Cinder's `Button`). Escape and a press outside close it.

A bar with no `menuToggle` keeps its links on one line. Set `overflow="wrap"` to let them take further lines on a narrow screen instead.

### Hosting a MegaMenu

The `items` snippet can render a [`MegaMenu`](../../../../mega-menu/src/components/mega-menu/README.md) beside `NavigationItem`s, which is how a marketing header gets a Products panel. Three rules apply:

- Give the MegaMenu its own `label`, such as `Products`. It is a nested `nav` landmark, so the default `Main navigation` would repeat the bar's name.
- Choose the panel placement from the `variant` the bar passes: `viewportPlacement={variant === 'mobile' ? 'inline' : 'overlay'}`. The overlay hangs under the 3.5rem bar on wide screens, while the collapsed mobile panel scrolls and needs the panel in flow.
- MegaMenu links are plain anchors, so the bar's automatic close does not fire for them. Pass an `onclick` to the MegaMenu that sets `mobileMenuOpen = false` when `event.target.closest('a')` exists and the click is unmodified.

The `marketing-header` example shows all three.

## Lining up with a page's column

The bar spans its parent. To line its brand and its last item up with a centered column of content, set `--cinder-navigation-content-max-inline-size` to that column's width, and `--cinder-navigation-padding-inline` to its side padding where that isn't `--cinder-space-4`. The surface and the line under it still span the window, and the compact menu opens across the whole bar with its links lined up with the column. A collapsible bar collapses on the room its contents have, so a column narrower than `48rem` shows the menu toggle even in a wide window. A bottom bar bounds its tabs to the width and ignores the padding.

```svelte
<div style="--cinder-navigation-content-max-inline-size: 72.5rem">
  <Navigation>
    <!-- brand, items, actions -->
  </Navigation>
</div>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged onto the root `<nav>` element. |
| `divided` | `boolean` | no | `true` | Draws a line between the bar and the page: under a top bar, above a bottom one. Set `false` for a bar set apart by its surface alone. |
| `label` | `string` | no | `"Main navigation"` | Accessible name for the <nav> landmark. Wins over any aria-label passed via rest. Default 'Main navigation'. |
| `labelsVisible` | `"always"` \| `"active"` \| `"never"` | no | `"always"` | Label visibility for mobile bottom-tab compositions. Hidden labels remain in the accessibility tree when wrapped in `[data-cinder-navigation-label]`. |
| `menuTogglePlacement` | `"after-brand"` \| `"before-brand"` | no | `"after-brand"` | Placement for the collapsible mobile menu toggle in top navigation bars. Ignored for `placement="bottom"`. |
| `mobileMenuOpen` | `boolean` | no | — | Two-way bindable open state of the mobile menu. |
| `overflow` | `"nowrap"` \| `"wrap"` | no | `"nowrap"` | How a top bar with no `menuToggle` handles links that do not fit on one line: `wrap` moves them onto further lines. A collapsible bar and a bottom bar ignore it. |
| `placement` | `"top"` \| `"bottom"` | no | `"top"` | Visual placement mode. `bottom` renders a mobile tab-bar composition, but still does not fix or stick itself to the viewport. |
| `actions` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `brand` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `items` | `(opaque)` | yes | — | Receives a context object with the current variant. Not expressible in JSON Schema; see the component types for the signature. |
| `menuToggle` | `(opaque)` | no | — | Snippet receiving toggle button attributes. Consumer renders the actual <button> and should mark decorative glyphs or icons inside it as aria-hidden so the button name comes from text or aria-label, not the ornament. Not expressible in JSON Schema; see the component types for the signature. |
| `onMobileMenuOpenChange` | `(opaque)` | no | — | Called with the new state when the bar opens or closes its mobile menu. Not called when the parent sets `mobileMenuOpen`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
