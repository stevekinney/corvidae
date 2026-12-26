<script lang="ts">
  import { Button } from '@lostgradient/cinder/button';
  import { ButtonGroup } from '@lostgradient/cinder/button-group';
  import { Stack } from '@lostgradient/cinder/stack';

  import { accounts, type Account } from './accounts.ts';

  let { account }: { account: Account | null | undefined } = $props();
  const label = $derived(account ? 'Signed in as' : 'Sign in as');
</script>

{#snippet choices()}
  {#each accounts as choice (choice.id)}
    <Button
      type="submit"
      name="account"
      value={choice.id}
      size="sm"
      variant={choice.id === account?.id ? 'primary' : 'secondary'}
      {...account ? { 'aria-pressed': choice.id === account.id } : {}}
    >
      {choice.name}
    </Button>
  {/each}
{/snippet}

<Stack direction="row" align="center" justify="center" wrap gap="var(--cinder-space-2)">
  <form method="post" action="/account">
    <Stack direction="row" align="center" gap="var(--cinder-space-2)">
      <span>{label}</span>
      {#if account}
        <!-- One of them is picked, so they are shown as one control. -->
        <ButtonGroup {label}>{@render choices()}</ButtonGroup>
      {:else}
        {@render choices()}
      {/if}
    </Stack>
  </form>
  {#if account}
    <form method="post" action="/sign-out">
      <Button type="submit" size="sm" variant="ghost">Sign out</Button>
    </form>
  {/if}
</Stack>
