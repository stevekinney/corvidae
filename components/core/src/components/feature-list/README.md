# FeatureList

<!-- generated:a11y-record:required -->

`FeatureList` presents a product's features, each with an optional icon, a title, a description and a learn-more link.

## Usage

```svelte
<script lang="ts">
  import { FeatureList } from '@lostgradient/cinder';

  const items = [
    {
      id: 'deploy',
      title: 'Push to deploy',
      description: 'Every merge to main ships behind a switch.',
    },
    {
      id: 'preview',
      title: 'Preview every branch',
      description: 'Each pull request gets its own URL.',
      href: '/previews',
    },
  ];
</script>

<FeatureList {items} />
```

Each feature is an item of a list with its title as a heading at `headingLevel` (default 3, typed 2 to 6). The default `grid` presentation sets each feature as a title-led block, in up to `columns` (2, 3 or 4) columns; the grid has fewer as its own container narrows, not the viewport. `presentation="list"` stacks compact items whose title runs in before the description on one line, for use beside a screenshot. Write a title with no closing punctuation: the list adds a full stop after it.

An item's `icon` is a snippet, such as a `@lucide/svelte` icon rendered in it, the same way KeyFacts takes one. It is decorative and hidden from assistive technology. `iconStyle="tile"` draws it in a `FeaturedIcon`, a small accent-tinted rounded square, above the title; `inline` draws a small accent icon before the title.

An item with an `href` gets a link after its description. Its visible text is `linkLabel` (default "Learn more"), and its accessible name adds the feature's title, such as "Learn more about Push to deploy", so a list of links is not a list of identical names.

The section's title belongs to `Section`: wrap the list in a display `Section` with an eyebrow, and set `headingLevel` one deeper than the Section's.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-feature-list`. |
| `columns` | `2` \| `3` \| `4` | no | `3` | The most columns a `grid` fills; it has fewer as its container narrows. A `list` ignores it. |
| `iconStyle` | `"tile"` \| `"inline"` | no | `"tile"` | `tile` draws each icon in a small accent-tinted rounded square; `inline` draws a small accent icon before the title. |
| `presentation` | `"grid"` \| `"list"` | no | `"grid"` | `grid` sets each feature as a title-led block in columns. `list` stacks compact items whose title runs in before the description on one line, for use beside a screenshot. |
| `headingLevel` | `(opaque)` | no | — | The heading level of each feature's title. Pick the level under the section's own title. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | The features, in reading order. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
