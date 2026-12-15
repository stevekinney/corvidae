# MegaMenu

Primary navigation with wide multi-column content panels, optional hover activation, shared viewport, indicator, and nested submenu columns.

The headings follow Cinder’s [group label pattern](../../../documentation/interface-guide.md#group-labels).

## Usage

```svelte
<script lang="ts">
  import { MegaMenu } from '@lostgradient/cinder';

  const items = [
    {
      id: 'products',
      label: 'Products',
      sections: [
        { id: 'all', title: 'Products', links: [{ id: 'ui', label: 'UI kit', href: '/ui' }] },
      ],
    },
  ];
</script>

<MegaMenu {items} openOnHover viewportVisible indicatorVisible />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional classes merged onto the root element. |
| `dir` | `"ltr"` \| `"rtl"` \| `"auto"` | no | — | Text direction used for layout and keyboard navigation. |
| `indicatorVisible` | `boolean` | no | `true` | Render an active trigger indicator bar. |
| `label` | `string` | no | `"Main navigation"` | Accessible name for the navigation landmark. |
| `openOnHover` | `boolean` | no | `false` | Hover opens top-level content instead of click-only mode. |
| `viewportPlacement` | `"inline"` \| `"overlay"` | no | `"inline"` | `inline` keeps the panel in normal flow below the triggers (the default). `overlay` takes it out of flow and anchors it under the trigger row, for a menu in a header or another fixed-height container. Use `inline` inside a collapsed mobile menu panel, which scrolls and would clip an overlay. Has no effect when `viewportVisible` is `false`. |
| `viewportVisible` | `boolean` | no | `true` | Render the shared content viewport wrapper. |
| `items` | `(opaque)` | yes | — | Top-level trigger/content entries. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->
