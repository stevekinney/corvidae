<script lang="ts">
  import '@lostgradient/cinder/styles';
  import { Alert } from '@lostgradient/cinder/alert';
  import { Button } from '@lostgradient/cinder/button';
  import { ButtonGroup } from '@lostgradient/cinder/button-group';
  import { Container } from '@lostgradient/cinder/container';
  import { Navigation } from '@lostgradient/cinder/navigation';
  import { NavigationItem } from '@lostgradient/cinder/navigation-item';
  import { Stack } from '@lostgradient/cinder/stack';

  import { accounts } from '../accounts.ts';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();

  const pages = [
    { href: '/', label: 'Pricing' },
    { href: '/plan', label: 'Your plan' },
    { href: '/export', label: 'Export' },
  ];

  const outcomes = new Map([
    ['paid', 'Thank you for your payment.'],
    ['processing', 'Your payment is still processing.'],
    ['cancelled', 'You left checkout, and nothing was charged.'],
    ['owned', 'You already have this.'],
    ['disputed', 'That payment is disputed.'],
    ['failed', 'That did not work, and nothing was charged. Try again.'],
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
      <form method="post" action="/account">
        <Stack direction="row" align="center" gap="var(--cinder-space-2)">
          <span>Signed in as</span>
          <ButtonGroup label="Signed in as">
            {#each accounts as account (account.id)}
              <Button
                type="submit"
                name="account"
                value={account.id}
                size="sm"
                variant={account.id === data.account?.id ? 'primary' : 'secondary'}
                aria-pressed={account.id === data.account?.id}
              >
                {account.name}
              </Button>
            {/each}
          </ButtonGroup>
        </Stack>
      </form>
    {/snippet}
  </Navigation>
</Container>

<Container as="main" maxWidth="narrow" centered padded style="padding-block: var(--cinder-space-6)">
  <Stack gap="var(--cinder-space-5)">
    {#if outcome}
      <Alert variant="neutral">{outcome}</Alert>
    {/if}
    {@render children()}
  </Stack>
</Container>
