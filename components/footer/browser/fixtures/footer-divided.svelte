<script lang="ts">
  import { default as Footer } from '@lostgradient/footer/components/footer/index.ts';

  const groups = [
    {
      id: 'directory',
      title: 'Directory',
      links: [
        { id: 'places', label: 'Places', href: '/places' },
        { id: 'neighborhoods', label: 'Neighborhoods', href: '/neighborhoods' },
      ],
    },
    {
      id: 'company',
      title: 'Company',
      links: [
        { id: 'about', label: 'About', href: '/about' },
        { id: 'careers', label: 'Careers', href: '/careers' },
      ],
    },
  ];
  const legalLinks = [
    { id: 'attributions', label: 'Attributions', href: '/attributions' },
    { id: 'privacy', label: 'Privacy', href: '/privacy' },
  ];
  const kinds = [
    { testId: 'divided', divided: true },
    { testId: 'undivided', divided: false },
  ];
</script>

<!-- COR-3600: each layout with its lines and with `divided={false}`. -->
<div class="footer-divided-fixture">
  {#each kinds as { testId, divided } (testId)}
    <div data-testid={testId}>
      <Footer
        brand="Studio hours"
        description="Happy hours going on now, closest first."
        {groups}
        {legalLinks}
        copyright="© 2026 Studio hours"
        label="{testId} footer"
        {divided}
      />
    </div>
  {/each}
  {#each kinds as { testId, divided } (testId)}
    <div data-testid="centered-{testId}">
      <Footer
        layout="centered"
        brand="Studio hours"
        {legalLinks}
        copyright="© 2026 Studio hours"
        label="{testId} centred footer"
        {divided}
      />
    </div>
  {/each}
</div>

<style>
  .footer-divided-fixture {
    display: grid;
    gap: var(--cinder-space-8);
  }
</style>
