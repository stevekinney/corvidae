# PlanSummary

<!-- generated:a11y-record:required -->

Shows a person's current plan: its name and price, where it stands, what it includes and a button to manage it. It takes plain data and form actions, so it works with any payment service.

Use [PricingCard](../../../../pricing-card/src/components/pricing-card/README.md) to present an offer and start checkout; use `PlanSummary` after subscription to show renewal and management.

## Usage

```svelte
<script lang="ts">
  import { PlanSummary } from '@lostgradient/cinder';
</script>

<PlanSummary
  plan={{
    name: 'Team',
    price: '$29 / month',
    status: 'active',
    date: '3 March 2027',
    features: ['Ten seats', 'Audit log'],
  }}
  manageAction={{ action: '/billing/portal' }}
/>
```

`status` is `active`, `ending`, `payment-problem`, `processing` or `ended`. Each has its own badge word and sentence, in a status region. The `active`, `ending`, `payment-problem` and `ended` sentences say when the plan renews, ends or ended from `date`, which is text the application formatted, as is `price`. A period written in `price`, such as "/ month", is set small and muted beside the amount.

An `ended` plan lists nothing as included and draws its price muted, so it does not read as a current plan. A `payment-problem` plan asks the person to update their payment method, and its manage button is primary.

`manageAction` is a `FormAction`: the button sends a `POST` of its `fields` to its `action`, hydrated or not. Once hydrated, a second press while the form is being sent does nothing.

With no `plan` it shows an empty state. It has a call to action only when `emptyCallToAction` is passed, with `href` or `formAction`:

```svelte
<PlanSummary emptyCallToAction={{ label: 'Choose a plan', href: '/pricing' }} />
```

Every visible string can be replaced: `statusLabels` for the badge words, `statusDescription(status, date)` for the sentences, and `manageLabel`, `featuresLabel`, `emptyTitle`, `emptyDescription` and `loadingStatus`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-plan-summary`. |
| `emptyDescription` | `string` | no | `"Your plan, its price and its renewal date will show here."` | The empty state's text. |
| `emptyTitle` | `string` | no | `"No plan"` | The empty state's title. |
| `featuresLabel` | `string` | no | `"Included"` | The label above the features. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | `3` | The level of the plan name's heading, and of the empty state's title. |
| `loadingStatus` | `string` | no | `"Submitting…"` | Announced while a form is being sent. |
| `manageLabel` | `string` | no | `"Manage plan"` | The manage button's text. |
| `emptyCallToAction` | `(opaque)` | no | — | The empty state's call to action. Without it the empty state has none. Not expressible in JSON Schema; see the component types for the signature. |
| `manageAction` | `(opaque)` | no | — | Where the manage button posts. Without it there is no button. Not expressible in JSON Schema; see the component types for the signature. |
| `plan` | `(opaque)` | no | — | The current plan. Without it an empty state is shown. Not expressible in JSON Schema; see the component types for the signature. |
| `statusDescription` | `(opaque)` | no | — | The sentence under the badge, for a status and the plan's `date`. It replaces every default sentence, such as "Renews on 3 March.". Not expressible in JSON Schema; see the component types for the signature. |
| `statusLabels` | `(opaque)` | no | — | The badge word for each status. A status left out keeps its default. Not expressible in JSON Schema; see the component types for the signature. |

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
