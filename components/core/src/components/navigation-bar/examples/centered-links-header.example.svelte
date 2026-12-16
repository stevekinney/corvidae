<script lang="ts" module>
  export const title = 'Centred links with one call to action';
  export const description =
    'Brand at the start, a centred link group, and a single Get started button at the end. The group centres between the brand and the button, not on the page midline.';
</script>

<script lang="ts">
  import { Button, NavigationBar, NavigationItem } from '@lostgradient/cinder';
  import Menu from '@lucide/svelte/icons/menu';
  import X from '@lucide/svelte/icons/x';

  let mobileMenuOpen = $state(false);
</script>

<div style="max-inline-size: 64rem;">
  <NavigationBar bind:mobileMenuOpen>
    {#snippet brand()}
      <a
        href="/"
        aria-label="Acme home"
        style="color: inherit; text-decoration: none; font-weight: var(--cinder-font-semibold);"
      >
        Acme
      </a>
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
      <div
        style="display: flex; flex: 1; gap: var(--cinder-space-1); justify-content: center; flex-direction: {variant ===
        'mobile'
          ? 'column'
          : 'row'}; align-items: {variant === 'mobile' ? 'stretch' : 'center'};"
      >
        <NavigationItem {variant} href="/features">Features</NavigationItem>
        <NavigationItem {variant} href="/pricing">Pricing</NavigationItem>
        <NavigationItem {variant} href="/about">About</NavigationItem>
        <NavigationItem {variant} href="/contact">Contact</NavigationItem>
      </div>
    {/snippet}
    {#snippet actions()}
      <Button variant="primary" size="sm" label="Get started" />
    {/snippet}
  </NavigationBar>
  <p style="padding: 16px;">Page content below the bar.</p>
</div>
