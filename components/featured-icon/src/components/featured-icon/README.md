# FeaturedIcon

<!-- generated:a11y-record:required -->

`FeaturedIcon` sets an icon inside a tinted shape, to lead a feature, an empty state, a contact method or a modal.

## Usage

```svelte
<script lang="ts">
  import Zap from '@lucide/svelte/icons/zap';
  import { FeaturedIcon } from '@lostgradient/cinder';
</script>

<FeaturedIcon icon={Zap} tone="success" shape="circle" size="lg" />
```

Pass the glyph as an `icon` component, such as one from `@lucide/svelte`. A caller that already holds a rendered glyph can pass it as children instead, as `FeatureList` does.

`tone` picks the colour family and `appearance` picks how it is filled: `soft` is a tinted fill, `solid` is a filled shape with a contrasting glyph, and `outline` is a bordered surface. `shape` is a rounded `square` or a `circle`, and `size` is `sm`, `md`, `lg` or `xl`. Every appearance of one size has the same box.

The icon is decorative by default and hidden from assistive technology. Pass `label` when the icon alone carries meaning: it becomes an image named by the label. Under forced colours every appearance becomes a bordered glyph.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"soft"` \| `"solid"` \| `"outline"` | no | `"soft"` | Soft is a tinted fill, solid is a filled shape with a contrasting glyph, and outline is a bordered surface. |
| `class` | `string` | no | — | Custom class merged with `.cinder-featured-icon`. |
| `label` | `string` | no | — | An accessible name. Without it the icon is decorative and hidden from assistive technology; with it the icon is an image named by the label. |
| `shape` | `"square"` \| `"circle"` | no | `"square"` | A rounded square or a circle. |
| `size` | `"sm"` \| `"md"` \| `"lg"` \| `"xl"` | no | `"md"` | The box size; the glyph scales with it. |
| `tone` | `"accent"` \| `"neutral"` \| `"success"` \| `"warning"` \| `"danger"` | no | `"accent"` | The colour family. Soft and outline icons take the tone's text colour; a solid icon takes its solid fill with the contrasting glyph. |
| `children` | `(opaque)` | no | — | An already rendered glyph, such as an `<svg>`, drawn in place of `icon`. Not expressible in JSON Schema; see the component types for the signature. |
| `icon` | `(opaque)` | no | — | An icon component, such as one from `@lucide/svelte`. It is drawn hidden from assistive technology. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
