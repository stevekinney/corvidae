# PricingComparison

<!-- generated:a11y-record:required -->

`PricingComparison` sets plans side by side, feature by feature, in a table with a sticky plan header, and as one block per plan when its container is narrow.

## Usage

```svelte
<script lang="ts">
  import { PricingComparison } from '@lostgradient/cinder';

  const tiers = [
    { id: 'starter', name: 'Starter', price: '$0', period: '/month' },
    {
      id: 'team',
      name: 'Team',
      price: '$29',
      period: '/month',
      featured: true,
      callToAction: { label: 'Start a trial', href: '/trial' },
    },
  ];

  const groups = [
    {
      id: 'core',
      label: 'Core',
      features: [
        { id: 'projects', label: 'Projects', values: { starter: '3', team: 'Unlimited' } },
        { id: 'domains', label: 'Custom domains', values: { starter: false, team: true } },
      ],
    },
  ];
</script>

<PricingComparison caption="Feature comparison of the Starter and Team plans" {tiers} {groups} />
```

A tier's `callToAction` takes a `label` and exactly one of `href`, which draws a link, and `formAction`, which draws a button in a form that sends a `POST` of its `fields` to its `action`, with or without JavaScript. Once hydrated, a second press while the form is being sent does nothing, and `loadingStatus` is announced.

A feature's `values` are keyed by tier id. `true` draws a check and `false` a dash, each with visually hidden "Included" or "Not included" text (override them with `includedLabel` and `notIncludedLabel`); a string is drawn as it is, such as "5 GB". A tier missing from `values` does not include the feature.

The component chooses its layout by its own width, not the viewport. At 48rem and wider it is a real table: a column per plan, a header row per group, and a row header per feature. Its plan header sticks to the top of the page as the table scrolls, and the table has no scroll container of its own, so sticky works against the page. A page with a sticky bar of its own sets `--cinder-pricing-comparison-sticky-offset` to the bar's height. Narrower, the table is hidden and one block per plan is shown instead, with its name as a heading at `headingLevel` (default 3), its price, its call to action, and only the features it includes, grouped. Exactly one of the two is ever displayed, so exactly one is read by assistive technology.

The `caption` names the table and the stacked layout. It is hidden visually unless `captionVisible` is set. A tier marked `featured` carries the `featuredLabel` badge (default "Most popular") in its header, so the plan is never marked by tint alone; only the first featured tier counts. A tier's `callToAction` is a link, and a tier without one has none. Repeated tier, group and feature ids keep only the first, and a group with no features is dropped.

Wrap the comparison in a display `Section` for its title, and set `headingLevel` one deeper than the Section's.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caption` | `string` | yes | — | The table's caption. It is also the accessible name of the stacked layout used in a narrow container. |
| `captionVisible` | `boolean` | no | `false` | Whether the caption is drawn. `false` keeps it in the table for assistive technology only. |
| `class` | `string` | no | — | Custom class merged with `.cinder-pricing-comparison`. |
| `featuredLabel` | `string` | no | `"Most popular"` | The visible label in the featured tier's header. |
| `featuresLabel` | `string` | no | `"Features"` | The heading, hidden visually, of the table's column of feature names. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | `3` | The heading level of each plan's name in the stacked layout. Pick the level under the section's own title. |
| `includedLabel` | `string` | no | `"Included"` | The text, hidden visually, of a feature a tier includes. |
| `loadingStatus` | `string` | no | `"Submitting…"` | Announced while a tier's `formAction` form is being sent. |
| `notIncludedLabel` | `string` | no | `"Not included"` | The text, hidden visually, of a feature a tier does not include. |
| `groups` | `(opaque)` | yes | — | The feature groups, in row order. Not expressible in JSON Schema; see the component types for the signature. |
| `tiers` | `(opaque)` | yes | — | The plans, in column order. With none, nothing is drawn. Not expressible in JSON Schema; see the component types for the signature. |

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
