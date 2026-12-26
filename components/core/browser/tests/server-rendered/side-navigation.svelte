<!--
  Sidebar, SideNavigationGroup and MegaMenu for `unhydrated-side-navigation.playwright.ts`
  (COR-3469): server HTML that is never hydrated. A sidebar behind a `popovertarget` button, a closed
  group, and a mega menu in each placement, one section of it with nested submenus.
-->
<script lang="ts">
  import {
    MegaMenu,
    SideNavigation,
    SideNavigationGroup,
    SideNavigationItem,
    Sidebar,
  } from '@lostgradient/cinder';

  const menu = [
    {
      id: 'products',
      label: 'Products',
      sections: [
        {
          id: 'build',
          title: 'Build',
          links: [
            { id: 'components', label: 'Components', href: '#components' },
            { id: 'tokens', label: 'Design tokens', href: '#tokens' },
          ],
        },
      ],
      submenu: [
        {
          id: 'frontend',
          label: 'Frontend',
          sections: [{ id: 'web', links: [{ id: 'ui', label: 'UI kit', href: '#ui' }] }],
        },
        {
          id: 'backend',
          label: 'Backend',
          sections: [{ id: 'server', links: [{ id: 'apis', label: 'APIs', href: '#apis' }] }],
        },
      ],
    },
    {
      id: 'resources',
      label: 'Resources',
      sections: [{ id: 'learn', links: [{ id: 'docs', label: 'Docs', href: '#docs' }] }],
    },
    {
      id: 'company',
      label: 'Company and careers',
      sections: [{ id: 'about', links: [{ id: 'about', label: 'About', href: '#about' }] }],
    },
    {
      id: 'support',
      label: 'Support and services',
      sections: [{ id: 'help', links: [{ id: 'help', label: 'Help', href: '#help' }] }],
    },
  ];
</script>

<button type="button" popovertarget="app-sidebar">Menu</button>

<Sidebar id="app-sidebar" label="Workspace">
  {#snippet navigation()}
    <SideNavigation ariaLabel="Workspace sections">
      <SideNavigationItem href="#dashboard">Dashboard</SideNavigationItem>
      <SideNavigationItem href="#projects">Projects</SideNavigationItem>
      <SideNavigationItem href="#reports">Reports</SideNavigationItem>
    </SideNavigation>
  {/snippet}
</Sidebar>

<!-- A server that kept the person's collapsed preference renders the rail; on a phone the drawer
     still has to draw its words. -->
<button type="button" popovertarget="rail-sidebar">Open rail</button>

<Sidebar id="rail-sidebar" label="Collapsed" collapsed>
  {#snippet navigation()}
    <SideNavigation ariaLabel="Collapsed sections">
      <SideNavigationItem href="#inbox" label="Inbox">Inbox</SideNavigationItem>
      <SideNavigationGroup label="Archive">
        <SideNavigationItem href="#sent" label="Sent">Sent</SideNavigationItem>
      </SideNavigationGroup>
    </SideNavigation>
  {/snippet}
</Sidebar>

<div data-testid="group">
  <SideNavigation ariaLabel="Sections">
    <SideNavigationGroup label="Settings" expanded={false}>
      <SideNavigationItem href="#general">General</SideNavigationItem>
      <SideNavigationItem href="#billing">Billing</SideNavigationItem>
    </SideNavigationGroup>
  </SideNavigation>
</div>

<div data-testid="inline">
  <MegaMenu label="Inline menu" items={menu} />
</div>

<div data-testid="overlay">
  <MegaMenu label="Overlay menu" items={menu} viewportPlacement="overlay" />
</div>

<p>Content after the menus.</p>
