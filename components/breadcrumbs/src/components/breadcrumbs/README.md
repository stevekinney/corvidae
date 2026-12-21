# Breadcrumbs

A navigation trail that shows the current page's position in a hierarchy.

## Usage

```svelte
<script lang="ts">
  import { Breadcrumbs } from '@lostgradient/cinder';
</script>

<Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Docs' }]} />
```

Set `monospace: true` on individual items that carry identifiers. The item keeps the monospace font in the trail, the phone back label, and any menu or default current-page popover that repeats its label.

## Wrapping trails

Set `overflow="wrap"` to show the full hierarchy across lines. Separators stay with their labels, and a label wider than the trail can break onto another line. This mode disables automatic folding and defaults to keeping the full trail at phone widths. Set `maxVisible` or `collapseBelow` explicitly to keep either behavior.

## Phone form

Below `collapseBelow` (640px by default) the inline phone form shows a back link labelled with the parent, the trail's separator, then the current page, which truncates first. The back chevron hangs, so its ink starts on the trail's edge, the edge a page title below it shares. The back link is a real link with the accessible name "Back to Runs" (`backLabel` words it), at least 44px tall. A trail with one entry shows just that entry, and `collapseBelow={false}` keeps the whole trail at every width and renders no back link.

`phoneLayout` defaults to `"inline"`. Set `phoneLayout="stacked"` to put the back link above the current page and align both to the trail's start edge. The `<nav>` exposes `data-cinder-phone-below` and `data-cinder-phone-layout` as styling hooks.

The phone form is chosen in CSS, so it is already on the first paint: server HTML holds both forms, the whole trail and the back link, and a viewport query shows one of them before any script runs. The hidden form is `display: none`, so the accessibility tree holds one form at a time, with one navigation landmark and one current page. The rules for the default 640px are in the component's stylesheet. Any other length brings the same rules in a small `<style>` element inside the trail, so a page whose Content Security Policy refuses inline styles keeps the default `collapseBelow`.

## A long current page

Give the last item a `popover` and it draws as a bordered button with a chevron that truncates its label with an ellipsis at 300px by default. `popover: true` fills the popover with the full label, which is what a long chat title needs; a snippet fills it with anything else.

```svelte
<script lang="ts">
  import { Breadcrumbs } from '@lostgradient/cinder';
</script>

<Breadcrumbs
  separator="›"
  items={[
    { label: 'Chat', href: '/chat' },
    { label: 'A very long chat title …', popover: true },
  ]}
/>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `backLabel` | `string` | no | `"Back to {label}"` | Accessible name of the phone back link; `{label}` is replaced by the parent's label. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-breadcrumbs`. |
| `collapseBelow` | `string` \| `false` | no | `"640px"` | Viewport width below which the trail collapses to a back link and the current page. A simple CSS length such as `'640px'`, or `false` to always show the whole trail. Chosen in CSS, so the first paint is already that form: the server HTML holds both forms, one exposed at a time. |
| `label` | `string` | no | `"Breadcrumb"` | Accessible name for the nav landmark. |
| `maxVisible` | `number` | no | — | How many ancestors show before the rest fold into a "…" menu. Unset, every ancestor shows and the earliest fold only while a crumb's words do not fit. |
| `overflow` | `"truncate"` \| `"wrap"` | no | `"truncate"` | Wrap the trail and its labels across lines, with no automatic folding or phone collapse. Explicit `maxVisible` and `collapseBelow` settings still apply. |
| `overflowLabel` | `string` | no | `"Show earlier pages"` | Accessible name of the "…" button that opens the hidden ancestors. |
| `phoneLayout` | `"inline"` \| `"stacked"` | no | `"inline"` | Arrange the phone back link and current page on one line or stack them. |
| `separator` | `string` | no | `"/"` | Custom string separator between entries. |
| `onOverflowNavigate` | `(opaque)` | no | — | Called when a link in the hidden-ancestors menu is clicked, with the entry it opens. Call `event.preventDefault()` to open the page without a reload, as an application's router does. The menu renders in a portal, outside the trail's own element, so a click handler on the trail never sees these links. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

<!-- generated:subcomponents:end -->
