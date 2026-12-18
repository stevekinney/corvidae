<script lang="ts" module>
  export const title = 'With a newsletter aside';
  export const description =
    'A NewsletterSignup in the aside: a column of its own on a wide footer, and below the link groups on a narrow one.';
</script>

<script lang="ts">
  import { Footer, NewsletterSignup } from '@lostgradient/cinder';

  const groups = [
    {
      id: 'product',
      title: 'Product',
      links: [
        { id: 'features', label: 'Features', href: '#features' },
        { id: 'pricing', label: 'Pricing', href: '#pricing' },
      ],
    },
    {
      id: 'company',
      title: 'Company',
      links: [
        { id: 'about', label: 'About', href: '#about' },
        { id: 'careers', label: 'Careers', href: '#careers' },
      ],
    },
  ];

  function subscribe(): Promise<void> {
    return Promise.resolve();
  }
</script>

<Footer
  brand="Acme"
  description="Deploys you can take back."
  {groups}
  legalLinks={[
    { id: 'privacy', label: 'Privacy', href: '#privacy' },
    { id: 'terms', label: 'Terms', href: '#terms' },
  ]}
  copyright="© 2026 Acme Inc."
>
  {#snippet aside()}
    <NewsletterSignup layout="stacked" placeholder="you@example.com" onSubmit={subscribe}>
      {#snippet note()}
        One email a month. Unsubscribe at any time.
      {/snippet}
    </NewsletterSignup>
  {/snippet}
</Footer>
