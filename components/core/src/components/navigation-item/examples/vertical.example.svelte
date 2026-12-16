<script lang="ts" module>
  export const title = 'Vertical items with icons';
  export const description =
    'The vertical variant for a sidebar: a rounded row with a soft fill for the current item, an icon before the label, and a disabled row.';
</script>

<script lang="ts">
  import { NavigationItem } from '@lostgradient/cinder';
  import House from '@lucide/svelte/icons/house';
  import Settings from '@lucide/svelte/icons/settings';
  import Users from '@lucide/svelte/icons/users';

  let current = $state('home');
</script>

<nav
  aria-label="Workspace"
  style="display: grid; gap: var(--cinder-space-1); max-inline-size: 16rem;"
>
  <NavigationItem
    variant="vertical"
    href="#home"
    active={current === 'home'}
    onclick={() => (current = 'home')}
  >
    {#snippet icon()}<House size={16} />{/snippet}
    Home
  </NavigationItem>
  <NavigationItem
    variant="vertical"
    href="#team"
    active={current === 'team'}
    onclick={() => (current = 'team')}
  >
    {#snippet icon()}<Users size={16} />{/snippet}
    Team
  </NavigationItem>
  <NavigationItem variant="vertical" disabled>
    {#snippet icon()}<Settings size={16} />{/snippet}
    Settings
  </NavigationItem>
</nav>
