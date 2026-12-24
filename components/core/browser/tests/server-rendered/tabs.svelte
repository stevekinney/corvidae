<!--
  Tabs for `unhydrated-tabs.playwright.ts` (COR-3464): server HTML that is never hydrated. A bar with
  panels, the first taller than the window so that revealing the second has somewhere to scroll, and
  a `links` bar long enough to scroll sideways at a phone width.
-->
<script lang="ts">
  import { Tab, TabList, TabPanel, Tabs } from '@lostgradient/cinder';

  const pages = ['Overview', 'Deployments', 'Environment variables', 'Access control', 'Audit log'];
</script>

<div data-testid="panels">
  <Tabs value="summary">
    <TabList label="Order">
      <Tab value="summary">Summary</Tab>
      <Tab value="history">History</Tab>
      <Tab value="billing" disabled>Billing</Tab>
    </TabList>
    <TabPanel value="summary">
      <div style="block-size: 120vh">Two boxes are on the way.</div>
    </TabPanel>
    <TabPanel value="history">
      <p>Placed on Monday, shipped on Tuesday.</p>
    </TabPanel>
    <TabPanel value="billing">
      <p>Billing is closed.</p>
    </TabPanel>
  </Tabs>
</div>

<div data-testid="links">
  <Tabs value="Overview" links>
    <TabList label="Settings">
      {#each pages as name (name)}
        <Tab value={name} href={`#${name.toLowerCase().replaceAll(' ', '-')}`}>{name}</Tab>
      {/each}
    </TabList>
  </Tabs>
</div>
