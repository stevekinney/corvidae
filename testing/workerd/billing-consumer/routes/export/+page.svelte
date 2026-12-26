<script lang="ts">
  import { Alert } from '@lostgradient/cinder/alert';
  import { Button } from '@lostgradient/cinder/button';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { Link } from '@lostgradient/cinder/link';
  import { UpgradePrompt } from '@lostgradient/cinder/upgrade-prompt';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog from '../../catalog.ts';
  import { money } from '../../format.ts';
  import { held, isLive } from '../../standing.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { pro, 'export-pack': pack } = catalog.products;

  const plan = $derived(data.summary?.plan);
  const livePlan = $derived(isLive(plan) ? plan : undefined);
  const standing = $derived(held(data.summary?.purchases ?? [], 'export-pack'));

  /** Why exporting is off, when something the account already has explains it. */
  const why = $derived.by(() => {
    if (livePlan?.status === 'processing') {
      return `Your payment for ${pro.name} is still processing, so exporting is off.`;
    }
    if (livePlan) {
      return `Your last payment for ${pro.name} did not go through, so exporting is off.`;
    }
    if (standing === 'processing') {
      return 'Your export pack payment is still processing, so exporting is off.';
    }
    if (standing === 'disputed') {
      return 'Your export pack payment is disputed, so exporting is off.';
    }
    return undefined;
  });
</script>

<svelte:head>
  <title>Export</title>
</svelte:head>

{#if !data.summary}
  <EmptyState headingLevel={2} title="Sign in to export your drawings">
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if data.open}
  <Alert variant="success">
    Exporting is open. Your drawings are ready.
    {#snippet actions()}
      <Button href="/export/drawing" download="drawing.svg" variant="primary" size="sm">
        Download a drawing
      </Button>
    {/snippet}
  </Alert>
{:else}
  {#if why}
    <Alert variant="warning">
      {why}
      {#snippet actions()}
        <Button href="/plan" size="sm" variant="secondary">
          {livePlan ? 'See your plan' : 'See your purchase'}
        </Button>
      {/snippet}
    </Alert>
  {:else}
    <UpgradePrompt
      headingLevel={2}
      title="Unlock exporting"
      reason="Save your drawings as image files."
      planName={pro.name}
      price={`${money(pro.prices.monthly.amount, catalog.currency)} a month`}
      callToActionLabel="Get Pro"
      formAction={{
        action: '/billing/checkout',
        fields: { price: 'pro.monthly', returnTo: '/export' },
      }}
    />
  {/if}
  <!-- What else would open it, or how what the account also has stands. -->
  {#if !standing}
    <p>
      Or <Link href="/" underline="always">buy the export pack</Link> once for
      {money(pack.prices.lifetime.amount, catalog.currency)}.
    </p>
  {:else if standing !== 'owned'}
    <!-- A pack that is owned and opens nothing, as after an account is closed, gets no line. -->
    {#if livePlan}
      <p>
        Your export pack is {standing}.
        <Link href="/plan" underline="always">See your purchase</Link>.
      </p>
    {:else}
      <p>
        Or <Link href="/" underline="always">get {pro.name}</Link> for
        {money(pro.prices.monthly.amount, catalog.currency)} a month.
      </p>
    {/if}
  {/if}
{/if}
