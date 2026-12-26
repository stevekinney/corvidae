<script lang="ts">
  import { Grid } from '@lostgradient/cinder/grid';
  import { PageHeader } from '@lostgradient/cinder/page-header';
  import { PricingCard } from '@lostgradient/cinder/pricing-card';

  import catalog, { featureNames } from '../catalog.ts';
  import { money } from '../format.ts';

  const { pro, 'export-pack': pack } = catalog.products;
</script>

<svelte:head>
  <title>Pricing</title>
</svelte:head>

<PageHeader title="Pricing" description="Pay each month, or buy once and keep it." />

<Grid minItemWidth="16rem" gap="var(--cinder-space-4)">
  <PricingCard
    headingLevel={2}
    name={pro.name}
    price={money(pro.prices.monthly.amount, catalog.currency)}
    period="a month"
    features={pro.features.map((feature) => featureNames[feature])}
    callToActionLabel="Get Pro"
    formAction={{
      action: '/billing/checkout',
      fields: { price: 'pro.monthly', returnTo: '/plan' },
    }}
  />
  <PricingCard
    headingLevel={2}
    name={pack.name}
    price={money(pack.prices.lifetime.amount, catalog.currency)}
    period="once"
    features={pack.features.map((feature) => featureNames[feature])}
    callToActionLabel="Buy the pack"
    formAction={{
      action: '/billing/checkout',
      fields: { price: 'export-pack.lifetime', returnTo: '/plan' },
    }}
  />
</Grid>
