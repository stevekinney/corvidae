<script lang="ts" module>
  export const title = 'Item states';
  export const description =
    'A navigation item as a link or a button: idle, the current page (aria-current), with an icon, and disabled. Hover and focus any item to see its other states.';
</script>

<script lang="ts">
  import { NavigationItem } from '@lostgradient/cinder';
  import Settings from '@lucide/svelte/icons/settings';
</script>

<div style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-1);">
  <NavigationItem href="#overview">Overview</NavigationItem>
  <NavigationItem href="#activity" active>Activity</NavigationItem>
  <NavigationItem href="#settings">
    {#snippet icon()}<Settings />{/snippet}
    Settings
  </NavigationItem>
  <NavigationItem onclick={() => {}} disabled>Billing</NavigationItem>
</div>
