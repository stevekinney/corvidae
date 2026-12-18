<script lang="ts" module>
  export const title = 'Centred';
  export const description =
    'A simple footer: one centred row of links, then the social icons, then the copyright.';
</script>

<script lang="ts">
  import { Footer } from '@lostgradient/cinder';
  import Mail from '@lucide/svelte/icons/mail';
  import Rss from '@lucide/svelte/icons/rss';

  const groups = [
    {
      id: 'site',
      title: 'Site',
      links: [
        { id: 'about', label: 'About', href: '#about' },
        { id: 'blog', label: 'Blog', href: '#blog' },
        { id: 'jobs', label: 'Jobs', href: '#jobs' },
        { id: 'press', label: 'Press', href: '#press' },
        { id: 'partners', label: 'Partners', href: '#partners' },
      ],
    },
  ];
</script>

<Footer
  layout="centered"
  {groups}
  legalLinks={[{ id: 'privacy', label: 'Privacy', href: '#privacy' }]}
  social={[
    { id: 'feed', label: 'Acme feed', href: '#feed', icon: Rss },
    { id: 'email', label: 'Email Acme', href: '#email', icon: Mail },
  ]}
  copyright="© 2026 Acme Inc. All rights reserved."
/>
