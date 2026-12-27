<script lang="ts">
  import { default as Footer } from '@lostgradient/footer/components/footer/index.ts';
  import mark from '../../src/test/fixtures/social-icon-fixture.svelte';

  // COR-3602: every list the footer draws itself, in both layouts, and one of the page's own.
  const link = (id: string, label: string) => ({ id, label, href: `/${id}` });
  const groups = [
    {
      id: 'product',
      title: 'Product',
      links: [link('features', 'Features'), link('pricing', 'Pricing')],
    },
  ];
  const legalLinks = [
    link('privacy', 'Privacy'),
    link('terms', 'Terms'),
    link('cookies', 'Cookies'),
  ];
</script>

{#snippet aside()}
  <ul>
    <li>A list of the page’s own</li>
    <li>keeps its margins</li>
  </ul>
{/snippet}

{#each ['columns', 'centered'] as const as layout (layout)}
  <div data-testid={layout}>
    <Footer
      {layout}
      label="Footer, {layout}"
      brand="Acme"
      {groups}
      {legalLinks}
      social={[
        { id: 'one', label: 'One', href: '/one', icon: mark },
        { id: 'two', label: 'Two', href: '/two', icon: mark },
      ]}
      copyright="© 2026 Acme"
      {aside}
    />
  </div>
{/each}
