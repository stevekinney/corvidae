<script lang="ts" module>
  export const title = 'Docs sidebar';
  export const description =
    'Documentation sidebar with grouped navigation sections. The active item receives aria-current="page".' +
    ' Composed inside Sidebar so the column collapses to a drawer below the 640px viewport breakpoint —' +
    ' resize your browser window to see the mobile drawer behavior.';
</script>

<script lang="ts">
  import {
    Button,
    Sidebar,
    SIDEBAR_MOBILE_MEDIA_QUERY,
    SideNavigation,
  } from '@lostgradient/cinder';
  import { MediaQuery } from 'svelte/reactivity';

  const mobile = new MediaQuery(SIDEBAR_MOBILE_MEDIA_QUERY, false);
  let collapsed = $state(mobile.current);

  $effect(() => {
    if (mobile.current) collapsed = true;
  });
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <div>
    <Button
      label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      onclick={() => (collapsed = !collapsed)}
    />
  </div>

  <div
    style="display: flex; min-height: 28rem; border: 1px solid var(--cinder-border); border-radius: 0.5rem; overflow: hidden;"
  >
    <Sidebar bind:collapsed label="Documentation">
      {#snippet navigation()}
        <SideNavigation ariaLabel="Documentation sections">
          <SideNavigation.Group label="Getting Started" collapsible={false}>
            <SideNavigation.Item href="#introduction" label="Introduction" active
              >Introduction</SideNavigation.Item
            >
            <SideNavigation.Item href="#installation" label="Installation"
              >Installation</SideNavigation.Item
            >
            <SideNavigation.Item href="#quick-start" label="Quick start"
              >Quick start</SideNavigation.Item
            >
          </SideNavigation.Group>
          <SideNavigation.Group label="Components" collapsible={false}>
            <SideNavigation.Item href="#button" label="Button">Button</SideNavigation.Item>
            <SideNavigation.Item href="#form-section" label="FormSection"
              >FormSection</SideNavigation.Item
            >
            <SideNavigation.Item href="#side-navigation" label="SideNavigation"
              >SideNavigation</SideNavigation.Item
            >
          </SideNavigation.Group>
          <SideNavigation.Group label="API Reference" collapsible={false}>
            <SideNavigation.Item href="#props" label="Props">Props</SideNavigation.Item>
            <SideNavigation.Item href="#types" label="Types">Types</SideNavigation.Item>
            <SideNavigation.Item href="#css-variables" label="CSS variables"
              >CSS variables</SideNavigation.Item
            >
          </SideNavigation.Group>
        </SideNavigation>
      {/snippet}
    </Sidebar>

    <main style="flex: 1; padding: 1.5rem;">
      <p style="margin: 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
        Main content area. Use the button above to fold the navigation to a rail: each row then
        shows its initial and names itself in a tooltip. Below 640px the navigation is a drawer that
        the same button opens.
      </p>
    </main>
  </div>
</div>
