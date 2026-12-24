import type { PageMetadata } from '@lostgradient/velveteen/universal';

export const metadata = {
  title: { absolute: 'Cinder — Svelte 5 component library' },
  description:
    'Interactive component documentation for Cinder, an accessible and SSR-safe Svelte 5 component library.',
  structuredData: ({ canonical, siteName, description, image }) => [
    {
      '@type': 'WebSite',
      '@id': `${canonical}#website`,
      name: siteName,
      url: canonical,
      description,
    },
    {
      '@type': 'SoftwareApplication',
      name: siteName,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Web',
      url: canonical,
      description,
      image,
    },
  ],
} satisfies PageMetadata;
