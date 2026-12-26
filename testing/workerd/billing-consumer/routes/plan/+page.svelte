<script lang="ts">
  import type { PlanState, PurchaseStatus } from '@lostgradient/billing';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { GroupedList } from '@lostgradient/cinder/grouped-list';
  import { GroupedListItem } from '@lostgradient/cinder/grouped-list-item';
  import { PageHeader } from '@lostgradient/cinder/page-header';
  import { PlanSummary } from '@lostgradient/cinder/plan-summary';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog, { featureNames } from '../../catalog.ts';
  import { inWords, money } from '../../format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const statuses: Record<PurchaseStatus, string> = {
    owned: 'Yours',
    processing: 'Processing',
    disputed: 'Disputed',
    refunded: 'Refunded',
  };

  function shown(plan: PlanState) {
    const every = plan.price.interval === 'monthly' ? 'a month' : 'a year';
    const date = plan.renewsAt ?? plan.endsAt;
    // A plan that has ended, or is not paid yet, includes nothing.
    const included = plan.status !== 'ended' && plan.status !== 'processing';
    const product = Object.entries(catalog.products).find(([name]) => name === plan.product)?.[1];
    return {
      name: plan.name,
      price: `${money(plan.price.amount, plan.price.currency)} ${every}`,
      status: plan.status,
      features: included ? (product?.features.map((feature) => featureNames[feature]) ?? []) : [],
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

<PageHeader title="Your plan" />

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
{:else}
  <PlanSummary emptyCallToAction={{ label: 'See pricing', href: '/' }} />
{/if}

{#if purchases.length > 0}
  <GroupedList header="One-time purchases">
    {#each purchases as purchase (purchase.id)}
      <GroupedListItem>
        {#snippet title()}{purchase.name}{/snippet}
        {#snippet subtitle()}Bought {inWords(purchase.purchasedAt)}{/snippet}
        {#snippet trailing()}{statuses[purchase.status]}{/snippet}
      </GroupedListItem>
    {/each}
  </GroupedList>
{/if}
