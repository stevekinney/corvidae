<script lang="ts" module>
  export const title = 'Horizontal items';
  export const description =
    'A link item, a button item, the current page marked with an accent underline, and a disabled item that leaves the tab order.';
</script>

<script lang="ts">
  import { NavigationItem } from '@lostgradient/cinder';

  let current = $state('overview');
</script>

<nav aria-label="Account" style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-2);">
  <NavigationItem
    href="#overview"
    active={current === 'overview'}
    onclick={() => (current = 'overview')}
  >
    Overview
  </NavigationItem>
  <NavigationItem
    href="#activity"
    active={current === 'activity'}
    onclick={() => (current = 'activity')}
  >
    Activity
  </NavigationItem>
  <NavigationItem active={current === 'export'} onclick={() => (current = 'export')}>
    Export
  </NavigationItem>
  <NavigationItem disabled>Billing</NavigationItem>
</nav>
