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

  const standing = $derived(held(data.summary?.purchases ?? [], 'export-pack'));
</script>

<svelte:head>
  <title>Export</title>
</svelte:head>

{#if !data.summary}
  <EmptyState headingLevel={2} title="Sign in to export your drawings">
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if data.open}
  <Alert variant="success">Exporting is open. Your drawings are ready.</Alert>
{:else}
  {#if isLive(data.summary.plan)}
    <Alert variant="warning">Your {pro.name} plan does not open exporting right now.</Alert>
    <div><Button href="/plan">See your plan</Button></div>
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
  {#if standing}
    <p>
      Your export pack is {standing}.
      <Link href="/plan" underline="always">See your purchase</Link>.
    </p>
  {:else}
    <p>
      Or <Link href="/" underline="always">buy the export pack</Link> once for
      {money(pack.prices.lifetime.amount, catalog.currency)}.
    </p>
  {/if}
{/if}
