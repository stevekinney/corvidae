<script lang="ts">
  import type { PlanStatus } from '@lostgradient/billing';
  import { Grid } from '@lostgradient/cinder/grid';
  import { PricingCard } from '@lostgradient/cinder/pricing-card';

  import catalog, { featureNames } from '../catalog.ts';
  import { inWords, money } from '../format.ts';
  import { held, isLive } from '../standing.ts';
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

  const purchases = $derived(data.summary?.purchases ?? []);
  const packStatus = $derived(held(purchases, 'export-pack'));
  // Whether what the account has opens exporting now.
  const opens = $derived(data.summary?.features.includes('export') ?? false);

  const proCard = $derived.by(() => {
    const plan = data.summary?.plan;
    const ends = plan?.endsAt ? inWords(plan.endsAt) : undefined;
    if (!isLive(plan)) {
      const caveat =
        packStatus === 'owned' && opens
          ? 'Your export pack already includes this.'
          : ends && `Your plan ended on ${ends}.`;
      return offer('pro.monthly', 'Get Pro', caveat);
    }
    const caveat =
      plan.status === 'payment-problem'
        ? 'Your last payment did not go through.'
        : ends && `Your plan ends on ${ends}.`;
    return had(planLabels[plan.status], 'See your plan', caveat);
  });

  const packLabels = { owned: 'Yours', processing: 'Processing', disputed: 'Disputed' };

  const packCard = $derived.by(() => {
    if (packStatus) {
      const caveat = packStatus === 'disputed' ? 'This payment is disputed.' : undefined;
      return had(packLabels[packStatus], 'See your purchase', caveat);
    }
    // A purchase that no longer stands was refunded, or lost to a dispute.
    const reversed = purchases.some((purchase) => purchase.product === 'export-pack')
      ? 'Your earlier purchase was refunded or reversed.'
      : undefined;
    const onPlan = isLive(data.summary?.plan) && opens;
    const keeps = onPlan ? 'Keeps exporting if your plan ends.' : undefined;
    const caveat = [reversed, keeps].filter(Boolean).join(' ');
    return offer('export-pack.lifetime', 'Buy the pack', caveat);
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
