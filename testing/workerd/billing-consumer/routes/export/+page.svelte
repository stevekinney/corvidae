<script lang="ts">
  import { Alert } from '@lostgradient/cinder/alert';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { Link } from '@lostgradient/cinder/link';
  import { PageHeader } from '@lostgradient/cinder/page-header';
  import { UpgradePrompt } from '@lostgradient/cinder/upgrade-prompt';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog from '../../catalog.ts';
  import { money } from '../../format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { pro, 'export-pack': pack } = catalog.products;
</script>

<svelte:head>
  <title>Export</title>
</svelte:head>

<PageHeader title="Export" />

{#if data.open === null}
  <EmptyState
    headingLevel={2}
    title="Pick an account"
    description="Then you can see whether it can export."
  >
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if data.open}
  <Alert variant="success">Exporting is open. Your drawings are ready.</Alert>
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
  <p>
    Or <Link href="/" underline="always">buy the export pack</Link> once for
    {money(pack.prices.lifetime.amount, catalog.currency)}.
  </p>
{/if}
