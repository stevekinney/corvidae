<script lang="ts" module>
  export const title = 'App-owned mobile trigger';
  export const description =
    'A top bar owns the drawer trigger outside the Sidebar, while the Sidebar keeps the drawer state and breakpoint.';
</script>

<script lang="ts">
  import {
    Button,
    NavigationItem,
    Sidebar,
    SIDEBAR_MOBILE_MEDIA_QUERY,
    SideNavigation,
    SideNavigationItem,
  } from '@lostgradient/cinder';
  import { MediaQuery } from 'svelte/reactivity';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();

  const uid = $props.id();
  const sidebarId = $derived(`${mountIdPrefix ?? uid}-workspace-sidebar`);
  // The trigger belongs to the drawer, which exists only below the Sidebar's breakpoint. Above it
  // the sidebar is the inline column, so there is nothing for the trigger to open.
  const mobile = new MediaQuery(SIDEBAR_MOBILE_MEDIA_QUERY, false);
  let collapsed = $state(mobile.current);

  // Crossing the breakpoint resets the sidebar: closed as a drawer, open as the inline column.
  $effect(() => {
    collapsed = mobile.current;
  });

  // One name for the control and `aria-expanded` for its state: a label that also flipped between
  // "open" and "close" would announce the state twice.
  const triggerLabel = 'Workspace navigation';
</script>

<div
  style="display: flex; min-height: 24rem; border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-lg); overflow: hidden;"
>
  <Sidebar id={sidebarId} bind:collapsed label="Workspace">
    {#snippet navigation()}
      <SideNavigation ariaLabel="Workspace sections">
        <SideNavigationItem href="#dashboard">Dashboard</SideNavigationItem>
        <SideNavigationItem href="#projects" active>Projects</SideNavigationItem>
        <SideNavigationItem href="#settings">Settings</SideNavigationItem>
      </SideNavigation>
    {/snippet}

    {#snippet footer()}
      <NavigationItem variant="vertical" href="#account">Account</NavigationItem>
    {/snippet}
  </Sidebar>

  <main style="flex: 1; display: flex; flex-direction: column; min-inline-size: 0;">
    <div
      style="display: flex; align-items: center; gap: var(--cinder-space-3); padding: var(--cinder-space-3) var(--cinder-space-4); border-bottom: var(--cinder-border-width) solid var(--cinder-border);"
    >
      {#if mobile.current}
        <Button
          label={triggerLabel}
          aria-controls={sidebarId}
          aria-expanded={!collapsed}
          onclick={() => (collapsed = !collapsed)}
        />
      {/if}
      <strong>Workspace</strong>
    </div>

    <div style="padding: 1rem;">
      <p style="margin: 0;">
        The trigger lives in app chrome, while Sidebar owns the drawer state and breakpoint.
      </p>
    </div>
  </main>
</div>
