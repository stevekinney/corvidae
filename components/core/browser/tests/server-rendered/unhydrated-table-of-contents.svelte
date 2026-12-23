<!--
  Two collapsible tables of contents, open and closed, over long sections. Server-rendered by
  `unhydrated-table-of-contents.playwright.ts` and never hydrated (COR-3478).
-->
<script lang="ts">
  import { TableOfContents } from '@lostgradient/cinder';

  const items = [
    { id: 'first', label: 'First section' },
    { id: 'second', label: 'Second section' },
  ];
</script>

<TableOfContents {items} collapsible ariaLabel="Open contents" />
<TableOfContents {items} collapsible open={false} ariaLabel="Closed contents" />

<h2 id="first">First section</h2>
<div style="block-size: 1200px"></div>
<h2 id="second">Second section</h2>
<div style="block-size: 1200px"></div>
