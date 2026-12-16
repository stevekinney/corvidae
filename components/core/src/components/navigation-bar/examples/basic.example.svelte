<script lang="ts" module>
  export const title = 'Basic navigation bar';
  export const description =
    'Brand, link and button navigation items, disabled state, and an action in the trailing slot.';
</script>

<script lang="ts">
  import { Button, NavigationBar, NavigationItem } from '@lostgradient/cinder';
  import Menu from '@lucide/svelte/icons/menu';
  import X from '@lucide/svelte/icons/x';
  let active = $state('home');
  let mobileMenuOpen = $state(false);
</script>

<NavigationBar bind:mobileMenuOpen menuTogglePlacement="before-brand">
  {#snippet brand()}
    <strong>Acme</strong>
  {/snippet}
  {#snippet menuToggle(attrs)}
    <Button
      {...attrs}
      variant="secondary"
      iconOnly
      label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
    >
      {#snippet leadingIcon()}
        {#if mobileMenuOpen}<X size={16} aria-hidden="true" />{:else}<Menu
            size={16}
            aria-hidden="true"
          />{/if}
      {/snippet}
    </Button>
  {/snippet}
  {#snippet items({ variant })}
    <NavigationItem {variant} onclick={() => (active = 'home')} active={active === 'home'}>
      Home
    </NavigationItem>
    <NavigationItem {variant} onclick={() => (active = 'docs')} active={active === 'docs'}>
      Docs
    </NavigationItem>
    <NavigationItem {variant} href="#blog" active={active === 'blog'}>Blog</NavigationItem>
    <NavigationItem {variant} disabled>Billing</NavigationItem>
  {/snippet}
  {#snippet actions()}
    <Button variant="primary" size="sm" label="Sign up" />
  {/snippet}
</NavigationBar>
