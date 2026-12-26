<script lang="ts">
  import type { PlanState, PurchaseStatus } from '@lostgradient/billing';
  import { Button } from '@lostgradient/cinder/button';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { GroupedList } from '@lostgradient/cinder/grouped-list';
  import { GroupedListItem } from '@lostgradient/cinder/grouped-list-item';
  import { PlanSummary } from '@lostgradient/cinder/plan-summary';
  import { Stack } from '@lostgradient/cinder/stack';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog, { featureNames } from '../../catalog.ts';
  import { inWords, money } from '../../format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  // A purchase that is yours needs no word beside it.
  const statuses: Record<PurchaseStatus, string> = {
    owned: '',
    processing: 'Processing',
    disputed: 'Disputed',
    // Refunded, or lost to a dispute.
    refunded: 'Returned',
  };

  function shown(plan: PlanState) {
    const every = plan.price.interval === 'monthly' ? 'a month' : 'a year';
    const date = plan.renewsAt ?? plan.endsAt;
    const product = Object.entries(catalog.products).find(([name]) => name === plan.product)?.[1];
    // What the account has now: a plan that has ended or is not being paid for may give nothing.
    const has = plan.status === 'ended' ? [] : (data.summary?.features ?? []);
    return {
      name: plan.name,
      price: `${money(plan.price.amount, plan.price.currency)} ${every}`,
      status: plan.status,
      features: (product?.features ?? [])
        .filter((feature) => has.includes(feature))
        .map((feature) => featureNames[feature]),
      ...(date === undefined ? {} : { date: inWords(date) }),
    };
  }

  /** What to say when a discount makes the next bill differ from the price. */
  function nextBill(plan: PlanState) {
    const { nextAmount, renewsAt, price } = plan;
    if (nextAmount === undefined || renewsAt === undefined) return {};
    const amount = money(nextAmount, price.currency);
    return {
      statusDescription: () => `Renews on ${inWords(renewsAt)} for ${amount} before tax.`,
    };
  }

  const plan = $derived(data.summary?.plan);
  const purchases = $derived(data.summary?.purchases ?? []);
</script>

<svelte:head>
  <title>Your plan</title>
</svelte:head>

{#snippet bought()}
  <GroupedList header="One-time purchases">
    {#each purchases as purchase (purchase.id)}
      <GroupedListItem>
        {#snippet title()}{purchase.name}{/snippet}
        {#snippet subtitle()}Bought {inWords(purchase.purchasedAt)}{/snippet}
        {#snippet trailing()}{statuses[purchase.status]}{/snippet}
      </GroupedListItem>
    {/each}
  </GroupedList>
{/snippet}

{#if !data.summary}
  <EmptyState headingLevel={2} title="Pick an account" description="Then you can see its plan.">
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if plan}
  <PlanSummary
    plan={shown(plan)}
    manageAction={{ action: '/billing/portal', fields: { returnTo: '/plan' } }}
    {...nextBill(plan)}
  />
  {#if purchases.length > 0}
    {@render bought()}
  {/if}
{:else if purchases.length > 0}
  {@render bought()}
  <Stack direction="row" align="center" wrap gap="var(--cinder-space-3)">
    <span>No monthly plan</span>
    <Button href="/" size="sm" variant="secondary">See pricing</Button>
  </Stack>
{:else}
  <PlanSummary emptyCallToAction={{ label: 'See pricing', href: '/' }} />
{/if}
