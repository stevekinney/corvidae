<!--
  Projects with linked titles and several links, server-renderable, for
  `feature-list-links.playwright.ts` (COR-3500). `style` sets the title's custom properties around
  both presentations.
-->
<script lang="ts">
  import { FeatureList } from '@lostgradient/cinder';

  let { style = '' }: { style?: string } = $props();

  const links = ['GitHub', 'npm', 'Writing', 'Documentation', 'Changelog', 'Examples'].map(
    (label) => ({ label, href: `#${label.toLowerCase()}` }),
  );
  const items = [
    {
      id: 'linked',
      title: 'Cinder',
      titleHref: '#cinder',
      description: 'A Svelte component library.',
      links,
    },
    {
      id: 'plain',
      title: 'Extraordinarily uncharacteristic configurations',
      description: 'A title with no link.',
    },
  ];
  const longWord = [
    {
      id: 'long-word',
      icon: glyph,
      title: 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(2),
      description: 'A title that is one word, wider than its column.',
    },
  ];
</script>

{#snippet glyph()}<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" /></svg>{/snippet}

<div class="feature-list-links" {style}>
  <div data-testid="grid"><FeatureList {items} headingLevel={2} /></div>
  <div data-testid="list"><FeatureList {items} presentation="list" headingLevel={2} /></div>
  <div data-testid="inline">
    <FeatureList items={longWord} iconStyle="inline" headingLevel={2} />
  </div>
  <!-- A bare heading, which only the foundation styles give a letter spacing. -->
  <h2 data-testid="base-heading">Base heading</h2>
</div>
