<script lang="ts" module>
  export const title = 'Pricing section';
  export const description =
    'A marketing pricing section: Section introduces three PricingCards, the middle one featured, and a SegmentedControl switches the prices between monthly and annual billing.';
</script>

<script lang="ts">
  import { Grid, PricingCard, Section, Segment, SegmentedControl } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const controlId = $derived(`${mountIdPrefix ?? uid}-billing`);

  let billing = $state('monthly');

  const plans = [
    {
      name: 'Starter',
      description: 'For side projects and trying things out.',
      monthly: 0,
      annual: 0,
      features: ['3 projects', 'Community support', '1 GB storage'],
      callToActionLabel: 'Start free',
      featured: false,
    },
    {
      name: 'Pro',
      description: 'For teams shipping to real customers.',
      monthly: 49,
      annual: 39,
      features: ['Unlimited projects', 'Priority support', 'Team roles', '100 GB storage'],
      callToActionLabel: 'Choose Pro',
      featured: true,
    },
    {
      name: 'Enterprise',
      description: 'For organisations with security needs.',
      monthly: 149,
      annual: 119,
      features: ['SSO and SCIM', 'Audit logs', 'Dedicated support', 'Unlimited storage'],
      callToActionLabel: 'Talk to sales',
      featured: false,
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Pricing"
  title="Pricing for teams of every size"
  description="Start free, then scale with advanced collaboration and enterprise controls."
>
  <div style="display: grid; gap: var(--cinder-space-8); justify-items: center;">
    <SegmentedControl
      id={controlId}
      selectionMode="single"
      bind:value={billing}
      label="Billing period"
      labelVisible={false}
    >
      <Segment value="monthly">Monthly</Segment>
      <Segment value="annual">Annual (save 20%)</Segment>
    </SegmentedControl>
    <Grid
      columns="repeat(auto-fit, minmax(min(16rem, 100%), 1fr))"
      gap="var(--cinder-space-6)"
      style="inline-size: 100%;"
    >
      {#each plans as plan (plan.name)}
        <PricingCard
          name={plan.name}
          description={plan.description}
          price={plan.monthly === 0
            ? 'Free'
            : `$${billing === 'annual' ? plan.annual : plan.monthly}`}
          period={plan.monthly === 0 ? '' : '/month'}
          features={plan.features}
          caveat={billing === 'annual' && plan.monthly > 0
            ? `Billed annually ($${plan.annual * 12} a year).`
            : undefined}
          callToActionLabel={plan.callToActionLabel}
          featured={plan.featured}
          onPlanSelect={() => {}}
        />
      {/each}
    </Grid>
  </div>
</Section>
