import type { LayoutMetadata } from '@lostgradient/velveteen/universal';

import { SITE_ORIGIN } from '../site-origin.ts';

export const metadata = {
  origin: SITE_ORIGIN,
  siteName: 'Cinder',
  title: (page) => `${page} — Cinder`,
  image: {
    src: '/social.png',
    alt: 'Cinder: components for product interfaces, beside a switch, button, checkbox and slider',
    width: 1200,
    height: 630,
  },
} satisfies LayoutMetadata;
