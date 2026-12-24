<!--
  The form calls to action of PricingCard, PricingComparison, PlanSummary and UpgradePrompt
  (COR-3566). It reads no browser global, so `unhydrated-pricing-forms.playwright.ts` renders this
  file on the server and serves the HTML without scripts, and the fixture host mounts it for the
  hydrated cases.
-->
<script lang="ts">
  import { PlanSummary, PricingCard, PricingComparison, UpgradePrompt } from '@lostgradient/cinder';

  const action = (name: string) => ({
    action: `/server-rendered/pricing-forms/${name}`,
    fields: { plan: 'pro', period: 'month' },
  });
</script>

<div data-testid="card">
  <PricingCard
    name="Pro"
    price="$29 / month"
    features={['Unlimited projects']}
    callToActionLabel="Choose Pro"
    formAction={action('card')}
  />
</div>

<div data-testid="comparison">
  <PricingComparison
    caption="Plans"
    tiers={[
      {
        id: 'pro',
        name: 'Pro',
        price: '$29',
        callToAction: { label: 'Start Pro', formAction: action('comparison') },
      },
    ]}
    groups={[
      {
        id: 'core',
        label: 'Core',
        features: [{ id: 'projects', label: 'Projects', values: { pro: 'Unlimited' } }],
      },
    ]}
  />
</div>

<div data-testid="summary">
  <PlanSummary
    plan={{ name: 'Pro', price: '$29 / month', status: 'active', features: ['Unlimited projects'] }}
    manageAction={action('summary')}
  />
</div>

<div data-testid="prompt">
  <UpgradePrompt
    title="Exports are a Pro feature"
    reason="Download every record."
    planName="Pro"
    price="$29 / month"
    formAction={action('prompt')}
  />
</div>
