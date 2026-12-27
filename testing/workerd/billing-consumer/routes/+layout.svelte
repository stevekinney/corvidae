<script lang="ts">
  import '@lostgradient/cinder/styles';
  import { Alert } from '@lostgradient/cinder/alert';
  import { Container } from '@lostgradient/cinder/container';
  import { Navigation } from '@lostgradient/cinder/navigation';
  import { NavigationItem } from '@lostgradient/cinder/navigation-item';
  import { PageHeader } from '@lostgradient/cinder/page-header';
  import { Stack } from '@lostgradient/cinder/stack';

  import AccountButtons from '../account-buttons.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();

  const pages = [
    { href: '/', label: 'Pricing', description: 'Pay each month, or buy once and keep it.' },
    { href: '/plan', label: 'Your plan' },
    { href: '/export', label: 'Export' },
  ];
  const current = $derived(pages.find((page) => page.href === data.path));

  const outcomes = new Map<string, ['success' | 'neutral' | 'warning' | 'danger', string]>([
    ['paid', ['success', 'Thank you for your payment.']],
    ['processing', ['neutral', 'Your payment is still processing.']],
    ['cancelled', ['neutral', 'You left checkout, and nothing was charged.']],
    ['owned', ['neutral', 'You already have this.']],
    ['disputed', ['warning', 'That payment is disputed.']],
    // A checkout or portal that would not open, and a payment that did not go through.
    ['failed', ['danger', 'Billing could not finish that, and nothing was charged. Try again.']],
  ]);
  const outcome = $derived(outcomes.get(data.outcome ?? ''));
</script>

<!-- The navigation pads itself, so this adds only what lines it up with the page below. -->
<Container maxWidth="narrow" centered style="padding-inline: var(--cinder-space-1)">
  <!-- No fill of its own, which in dark would stop at the column's edges. -->
  <Navigation overflow="wrap" divided={false} style="background: transparent">
    {#snippet items({ variant })}
      {#each pages as page (page.href)}
        <NavigationItem {variant} href={page.href} active={data.path === page.href}>
          {page.label}
        </NavigationItem>
      {/each}
    {/snippet}
    {#snippet actions()}
      {#if data.account}
        <AccountButtons account={data.account} />
      {/if}
    {/snippet}
  </Navigation>
</Container>

<Container as="main" maxWidth="narrow" centered padded style="padding-block: var(--cinder-space-6)">
  <Stack gap="var(--cinder-space-5)">
    <!-- The title comes first, so that it is at the same height on every page. -->
    {#if current}
      <PageHeader
        title={current.label}
        {...current.description ? { description: current.description } : {}}
      />
    {/if}
    {#if outcome}
      <Alert variant={outcome[0]}>{outcome[1]}</Alert>
    {/if}
    {@render children()}
  </Stack>
</Container>
