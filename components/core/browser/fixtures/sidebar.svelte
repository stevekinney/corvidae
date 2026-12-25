<script lang="ts">
  import {
    Button,
    NavigationItem,
    SideNavigation,
    SideNavigationGroup,
    SideNavigationItem,
    SIDEBAR_MOBILE_MEDIA_QUERY,
    Sidebar,
    Spinner,
    Stack,
    Surface,
  } from '@lostgradient/cinder';
  import { MediaQuery } from 'svelte/reactivity';

  const mobile = new MediaQuery(SIDEBAR_MOBILE_MEDIA_QUERY, false);
  let collapsed = $state(mobile.current);

  $effect(() => {
    if (mobile.current) collapsed = true;
  });

  // `?view=spinner` puts an animation that never ends in the drawer.
  const spinning =
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).get('view') === 'spinner';
</script>

<Stack>
  <div>
    <Button
      label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      onclick={() => (collapsed = !collapsed)}
    />
  </div>

  <Surface class="sidebar-fixture-surface">
    <Sidebar bind:collapsed label="Workspace">
      {#snippet navigation()}
        <SideNavigation ariaLabel="Workspace sections">
          {#snippet children()}
            <SideNavigationItem href="#dashboard">
              {#snippet children()}Dashboard{/snippet}
            </SideNavigationItem>
            <SideNavigationItem href="#projects" active>
              {#snippet children()}Projects{/snippet}
            </SideNavigationItem>
            <SideNavigationGroup label="Settings">
              {#snippet children()}
                <SideNavigationItem href="#general">
                  {#snippet children()}General{/snippet}
                </SideNavigationItem>
                <SideNavigationItem href="#billing">
                  {#snippet children()}Billing{/snippet}
                </SideNavigationItem>
              {/snippet}
            </SideNavigationGroup>
          {/snippet}
        </SideNavigation>
      {/snippet}

      {#snippet footer()}
        {#if spinning}<Spinner />{/if}
        <NavigationItem variant="vertical" href="#account">
          {#snippet children()}Account{/snippet}
        </NavigationItem>
      {/snippet}
    </Sidebar>

    <main class="main padding-block-4 padding-inline-4">
      <p>Main content area.</p>
      <p>Resize the viewport below 640px to see the mobile drawer behavior.</p>
    </main>
  </Surface>

  <Surface data-testid="sidebar-rail-labels" class="sidebar-fixture-sidebar-rail-labels-layout">
    <Sidebar collapsed railLabels label="Labelled rail">
      {#snippet navigation()}
        <SideNavigation ariaLabel="Labelled rail sections">
          {#snippet children()}
            {#each ['Home', 'Chats', 'Capabilities', 'Schedules'] as name (name)}
              <SideNavigationItem href={`#rail-${name.toLowerCase()}`}>
                {#snippet icon()}<span>{name.slice(0, 1)}</span>{/snippet}
                {#snippet children()}{name}{/snippet}
              </SideNavigationItem>
            {/each}
            <SideNavigationGroup label="Build" collapsible={false}>
              {#snippet children()}
                <SideNavigationItem href="#rail-workflows">
                  {#snippet icon()}<span>W</span>{/snippet}
                  {#snippet children()}Workflows{/snippet}
                </SideNavigationItem>
              {/snippet}
            </SideNavigationGroup>
          {/snippet}
        </SideNavigation>
      {/snippet}
    </Sidebar>
  </Surface>
</Stack>

<style>
  :global(.sidebar-fixture-surface) {
    display: flex;
    min-height: 24rem;
    overflow: hidden;
  }

  .main {
    flex: 1;
  }

  :global(.sidebar-fixture-sidebar-rail-labels-layout) {
    display: flex;
    min-height: 20rem;
    overflow: hidden;
  }
</style>
