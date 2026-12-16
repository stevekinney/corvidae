<script lang="ts" module>
  export const title = 'Vertical rows';
  export const description =
    'variant="vertical" is the sidebar row: full width, a flat fill for the current page and a quieter tint on hover.';
</script>

<script lang="ts">
  import { NavigationItem } from '@lostgradient/cinder';
  import CreditCard from '@lucide/svelte/icons/credit-card';
  import House from '@lucide/svelte/icons/house';
  import Settings from '@lucide/svelte/icons/settings';
</script>

<nav
  aria-label="Account"
  style="display: grid; gap: var(--cinder-space-1); max-inline-size: 16rem;"
>
  <NavigationItem href="#home" variant="vertical" active>
    {#snippet icon()}<House />{/snippet}
    Home
  </NavigationItem>
  <NavigationItem href="#settings" variant="vertical">
    {#snippet icon()}<Settings />{/snippet}
    Settings
  </NavigationItem>
  <NavigationItem onclick={() => {}} variant="vertical" disabled>
    {#snippet icon()}<CreditCard />{/snippet}
    Billing
  </NavigationItem>
</nav>
