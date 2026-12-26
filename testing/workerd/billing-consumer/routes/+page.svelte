<script lang="ts">
  import type { PlanStatus } from '@lostgradient/billing';
  import { Grid } from '@lostgradient/cinder/grid';
  import { PricingCard } from '@lostgradient/cinder/pricing-card';

  import catalog, { featureNames } from '../catalog.ts';
  import { inWords, money } from '../format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { pro, 'export-pack': pack } = catalog.products;

  /** A card that offers to buy. */
  function offer(price: string, callToActionLabel: string, caveat?: string) {
    const fields = { price, returnTo: '/plan' };
    return {
      callToActionLabel,
      formAction: { action: '/billing/checkout', fields },
      ...(caveat ? { caveat } : {}),
    };
  }

  /** A card for what the account has already, which leads to it instead. */
  function had(selectedLabel: string, callToActionLabel: string, caveat?: string) {
    return {
      selected: true,
      selectedLabel,
      callToActionLabel,
      href: '/plan',
      ...(caveat ? { caveat } : {}),
    };
  }

  const planLabels: Record<Exclude<PlanStatus, 'ended'>, string> = {
    active: 'Active',
    ending: 'Ending',
    'payment-problem': 'Payment problem',
    processing: 'Processing',
  };

  // Billing starts no second subscription while one has not ended.
  const proCard = $derived.by(() => {
    const plan = data.summary?.plan;
    if (!plan) return offer('pro.monthly', 'Get Pro');
    const ends = plan.endsAt ? inWords(plan.endsAt) : undefined;
    if (plan.status === 'ended') {
      return offer('pro.monthly', 'Get Pro', ends && `Your plan ended on ${ends}.`);
    }
    const label = planLabels[plan.status];
    if (plan.status === 'processing') return had(label, 'View your plan');
    return had(label, 'Current plan', ends && `Your plan ends on ${ends}.`);
  });

  // Billing sells the pack again only once every purchase of it has been refunded or lost.
  const packCard = $derived.by(() => {
    const statuses = (data.summary?.purchases ?? [])
      .filter((purchase) => purchase.product === 'export-pack')
      .map((purchase) => purchase.status);
    if (statuses.includes('owned')) return had('Yours', 'You have this');
    if (statuses.includes('processing')) return had('Processing', 'View your plan');
    if (statuses.includes('disputed')) return had('Disputed', 'View your plan');
    const refunded = statuses.length > 0 ? 'Your earlier purchase was refunded.' : undefined;
    return offer('export-pack.lifetime', 'Buy the pack', refunded);
  });
</script>

<svelte:head>
  <title>Pricing</title>
</svelte:head>

<Grid minItemWidth="16rem" gap="var(--cinder-space-4)">
  <PricingCard
    headingLevel={2}
    name={pro.name}
    price={money(pro.prices.monthly.amount, catalog.currency)}
    period="a month"
    features={pro.features.map((feature) => featureNames[feature])}
    {...proCard}
  />
  <PricingCard
    headingLevel={2}
    name={pack.name}
    price={money(pack.prices.lifetime.amount, catalog.currency)}
    period="once"
    features={pack.features.map((feature) => featureNames[feature])}
    {...packCard}
  />
</Grid>
