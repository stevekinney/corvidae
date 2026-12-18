<script lang="ts" module>
  export const title = 'Four columns with social icons';
  export const description =
    'A brand column with a mission line beside three link groups, and icon-only social links at the inline end of the legal row.';
</script>

<script lang="ts">
  import { Footer } from '@lostgradient/cinder';
  import Mail from '@lucide/svelte/icons/mail';
  import MessageCircle from '@lucide/svelte/icons/message-circle';
  import Rss from '@lucide/svelte/icons/rss';

  const groups = [
    {
      id: 'product',
      title: 'Product',
      links: [
        { id: 'features', label: 'Features', href: '#features' },
        { id: 'pricing', label: 'Pricing', href: '#pricing' },
        { id: 'changelog', label: 'Changelog', href: '#changelog' },
      ],
    },
    {
      id: 'resources',
      title: 'Resources',
      links: [
        { id: 'docs', label: 'Documentation', href: '#docs' },
        { id: 'guides', label: 'Guides', href: '#guides' },
        { id: 'status', label: 'Status', href: '#status' },
      ],
    },
    {
      id: 'company',
      title: 'Company',
      links: [
        { id: 'about', label: 'About', href: '#about' },
        { id: 'careers', label: 'Careers', href: '#careers' },
        { id: 'press', label: 'Press', href: '#press' },
      ],
    },
  ];

  const social = [
    { id: 'feed', label: 'Acme feed', href: '#feed', icon: Rss },
    { id: 'community', label: 'Acme community', href: '#community', icon: MessageCircle },
    { id: 'email', label: 'Email Acme', href: '#email', icon: Mail },
  ];

  const legalLinks = [
    { id: 'privacy', label: 'Privacy', href: '#privacy' },
    { id: 'terms', label: 'Terms', href: '#terms' },
  ];
</script>

<Footer
  brand="Acme"
  description="Deploys you can take back, for teams that ship on a Friday."
  {groups}
  {legalLinks}
  {social}
  copyright="© 2026 Acme Inc."
/>
