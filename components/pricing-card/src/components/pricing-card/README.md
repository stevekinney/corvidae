# PricingCard

Presents a single pricing plan with its name, price, feature list, an optional caveat line, and a call-to-action button, with a selectable/active state.

Use `PricingCard` to offer a plan and start checkout. Use [PlanSummary](../../../../plan-summary/src/components/plan-summary/README.md) for a person's current subscription, renewal and management.

## Usage

```svelte
<script lang="ts">
  import { PricingCard } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 22rem;">
  <PricingCard
    name="Growth"
    price="$29/month"
    features={['Unlimited projects', '50 GB storage', 'Email & chat support', 'Advanced analytics']}
    caveat="Billed annually. Monthly billing available at $35/month."
    callToActionLabel="Start free trial"
    onPlanSelect={() => {}}
  />
</div>
```

Pass `formAction` to start a checkout with an ordinary form: the CTA becomes a submit button that sends a `POST` of `fields` to `action`, with or without JavaScript. It cannot be combined with `href`, and `onPlanSelect` may be added for analytics. Once hydrated, a second press while the form is being sent does nothing, and `loadingStatus` is announced:

```svelte
<PricingCard
  name="Pro"
  price="$29/month"
  features={['Unlimited projects']}
  callToActionLabel="Choose Pro"
  formAction={{ action: '/checkout', fields: { plan: 'pro' } }}
/>
```

Pass `href` (plus optional `target`/`rel`) to render the CTA as a link instead of a button. `onPlanSelect` is optional in that case, but not mutually exclusive with `href` — pass both to navigate and still run a side effect such as analytics:

```svelte
<PricingCard
  name="Pro"
  price="$29/month"
  features={['Unlimited projects', '50 GB storage', 'Priority support']}
  callToActionLabel="Continue to checkout"
  href="/checkout?plan=pro"
  target="_blank"
  rel="noopener noreferrer"
  onPlanSelect={() => {
    // e.g. track an analytics event before navigation
  }}
/>
```

Add `description` for one line under the plan name and `period` (such as `"/month"`) for the billing period beside the price in smaller, muted text. `price` stays verbatim, so a price that already carries its period, such as `"$9/mo"`, renders as it always did.

Set `featured` on the tier the page recommends. It draws an accent border and ring, makes the call to action a primary button (a card that is also `selected` keeps a secondary one, since "Current plan" has nothing left to push), and shows a badge in the header whose text comes from `featuredLabel` (default "Most popular"). `featured` and `selected` are different statements: `selected` says "this is your current plan" and sets `aria-current` and a "Selected" badge; `featured` says "we recommend this one" and sets neither, so a card can be both. For a full section, put three cards in a `Grid` under a display `Section`, as the pricing-section example does.

## Guidance

### Use When

- Letting users compare and select subscription tiers or product plans.
- Highlighting one tier as selected or recommended in a pricing comparison.

### Avoid When

- Showing generic grouped content without a distinct price or CTA — use card instead.
- Displaying a single key metric in isolation — use statistic or statistic-group instead.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `callToActionLabel` | `string` | yes | — | Label for the call-to-action button. |
| `caveat` | `string` | no | — | Optional footnote or caveat beneath the features list; the runtime API also accepts a template-only snippet (e.g. a terms link). |
| `class` | `string` | no | — | Custom class merged with `.cinder-pricing-card`. |
| `description` | `string` | no | — | One line under the plan name that says who the plan is for. |
| `featured` | `boolean` | no | `false` | Marks the tier the page recommends: an accent border and ring, a primary call to action, and a badge in the header. Independent of `selected`, which marks the visitor's current plan. |
| `featuredLabel` | `string` | no | `"Most popular"` | The text of the badge a `featured` card shows in its header. |
| `features` | `string`[] | yes | — | Feature strings to display in the bulleted list. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | `3` | The level of the plan name's heading. |
| `href` | `string` | no | — | When set, the CTA renders as an anchor (`<a href>`) instead of a `<button>`. The outer card structure stays a fixed `<div>` — only the inner CTA element swaps. |
| `loadingStatus` | `string` | no | `"Submitting…"` | Announced while a `formAction` form is being sent. |
| `name` | `string` | yes | — | Plan name displayed as the card heading. |
| `period` | `string` | no | — | The billing period, such as "/month", set beside the price in smaller, muted text. |
| `price` | `string` | yes | — | Price string, e.g. "$9/mo" or "Free". |
| `rel` | `string` \| `null` | no | — | `rel` for the CTA anchor. Only applied when `href` is set. |
| `selected` | `boolean` | no | `false` | Whether this card is the currently selected plan. |
| `selectedLabel` | `string` | no | `"Selected"` | The text of the flag a `selected` card shows in its header. |
| `formAction` | `(opaque)` | no | — | When set, the CTA is a submit button in a form that posts `fields` to `action`. Not allowed with `href`. Not expressible in JSON Schema; see the component types for the signature. |
| `onPlanSelect` | `(opaque)` | no | — | Called when the CTA is activated. Required when neither `href` nor `formAction` is set, since the button then does nothing else. Optional beside either of them, where it runs as well as the navigation or the form's submission, for example for analytics. Not expressible in JSON Schema; see the component types for the signature. |
| `target` | `(opaque)` | no | — | `target` for the CTA anchor. Only applied when `href` is set. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
