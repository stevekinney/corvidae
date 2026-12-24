<!--
  Test-only harness for server HTML and hydration: the readouts show what Tabs told its caller.
  Not a public component.
-->
<script lang="ts">
  import { untrack } from 'svelte';

  import Tab from '../tab/tab.svelte';
  import TabList from '../tab-list/tab-list.svelte';
  import TabPanel from '../tab-panel/tab-panel.svelte';
  import Tabs from './tabs.svelte';

  let {
    initialValue = 'one',
    links = false,
    hrefs = links,
    lazy = false,
    refuse = false,
    second = 'two',
  }: {
    initialValue?: string;
    links?: boolean;
    hrefs?: boolean;
    lazy?: boolean;
    refuse?: boolean;
    /** The second tab's value, for one a fragment has to encode. */
    second?: string;
  } = $props();

  let value = $state(untrack(() => initialValue));
  let changes = $state<string[]>([]);
</script>

<output data-testid="value-readout">{value}</output>
<output data-testid="change-readout">{changes.join(',')}</output>

<Tabs
  bind:value
  {links}
  onValueChange={(next) => changes.push(next)}
  {...refuse ? { onValueChangeRequest: () => value } : {}}
>
  <TabList label="Harness">
    <Tab value="one" {...hrefs ? { href: '/one' } : {}}>One</Tab>
    <Tab value={second} {...hrefs ? { href: '/two' } : {}}>Two</Tab>
    <Tab value="three" disabled {...hrefs ? { href: '/three' } : {}}>Three</Tab>
  </TabList>
  <TabPanel value="one" {lazy}>first body</TabPanel>
  <TabPanel value={second} {lazy}>second body</TabPanel>
  <TabPanel value="three" {lazy}>third body</TabPanel>
</Tabs>
