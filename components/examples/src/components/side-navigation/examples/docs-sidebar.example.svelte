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
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Braces from '@lucide/svelte/icons/braces';
  import Download from '@lucide/svelte/icons/download';
  import FileText from '@lucide/svelte/icons/file-text';
  import MousePointerClick from '@lucide/svelte/icons/mouse-pointer-click';
  import Palette from '@lucide/svelte/icons/palette';
  import PanelLeft from '@lucide/svelte/icons/panel-left';
  import TextCursorInput from '@lucide/svelte/icons/text-cursor-input';
  import Zap from '@lucide/svelte/icons/zap';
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
          <!-- Every row has an icon: on the folded rail an icon is what tells rows apart, and rows
               that share a first letter (Introduction, Installation) would otherwise share an initial. -->
          <SideNavigation.Group label="Getting Started" collapsible={false}>
            <SideNavigation.Item href="#introduction" label="Introduction" active>
              {#snippet icon()}<BookOpen size={16} />{/snippet}
              Introduction
            </SideNavigation.Item>
            <SideNavigation.Item href="#installation" label="Installation">
              {#snippet icon()}<Download size={16} />{/snippet}
              Installation
            </SideNavigation.Item>
            <SideNavigation.Item href="#quick-start" label="Quick start">
              {#snippet icon()}<Zap size={16} />{/snippet}
              Quick start
            </SideNavigation.Item>
          </SideNavigation.Group>
          <SideNavigation.Group label="Components" collapsible={false}>
            <SideNavigation.Item href="#button" label="Button">
              {#snippet icon()}<MousePointerClick size={16} />{/snippet}
              Button
            </SideNavigation.Item>
            <SideNavigation.Item href="#form-section" label="FormSection">
              {#snippet icon()}<TextCursorInput size={16} />{/snippet}
              FormSection
            </SideNavigation.Item>
            <SideNavigation.Item href="#side-navigation" label="SideNavigation">
              {#snippet icon()}<PanelLeft size={16} />{/snippet}
              SideNavigation
            </SideNavigation.Item>
          </SideNavigation.Group>
          <SideNavigation.Group label="API Reference" collapsible={false}>
            <SideNavigation.Item href="#props" label="Props">
              {#snippet icon()}<Braces size={16} />{/snippet}
              Props
            </SideNavigation.Item>
            <SideNavigation.Item href="#types" label="Types">
              {#snippet icon()}<FileText size={16} />{/snippet}
              Types
            </SideNavigation.Item>
            <SideNavigation.Item href="#css-variables" label="CSS variables">
              {#snippet icon()}<Palette size={16} />{/snippet}
              CSS variables
            </SideNavigation.Item>
          </SideNavigation.Group>
        </SideNavigation>
      {/snippet}
    </Sidebar>

    <main style="flex: 1; padding: 1.5rem;">
      <p style="margin: 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
        Main content area. Use the button above to fold the navigation to a rail: each row then
        shows its icon and names itself in a tooltip. Below 640px the navigation is a drawer that
        the same button opens.
      </p>
    </main>
  </div>
</div>
