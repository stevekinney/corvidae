<script lang="ts" module>
  export const title = 'Bottom mobile tabs';
  export const description =
    'NavigationBar can render a bottom tab-bar composition while links keep aria-current semantics. Every tab shows an icon and its label, so no tab is a bare glyph.';
</script>

<script lang="ts">
  import { NavigationBar, NavigationItem } from '@lostgradient/cinder';
  import House from '@lucide/svelte/icons/house';
  import Search from '@lucide/svelte/icons/search';
  import Settings from '@lucide/svelte/icons/settings';

  let active = $state('home');
</script>

<div style="max-width: 28rem; border: 1px solid var(--cinder-border);">
  <main style="min-height: 10rem; padding: var(--cinder-space-4);">
    <strong>{active}</strong>
  </main>
  <NavigationBar placement="bottom" label="Mobile primary navigation">
    {#snippet items({ variant })}
      <NavigationItem {variant} onclick={() => (active = 'home')} active={active === 'home'}>
        {#snippet icon()}<House />{/snippet}
        Home
      </NavigationItem>
      <NavigationItem {variant} onclick={() => (active = 'search')} active={active === 'search'}>
        {#snippet icon()}<Search />{/snippet}
        Search
      </NavigationItem>
      <NavigationItem
        {variant}
        onclick={() => (active = 'settings')}
        active={active === 'settings'}
      >
        {#snippet icon()}<Settings />{/snippet}
        Settings
      </NavigationItem>
    {/snippet}
  </NavigationBar>
</div>
