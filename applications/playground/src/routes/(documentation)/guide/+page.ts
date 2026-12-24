import type { PageMetadata } from '@lostgradient/velveteen/universal';

import { documentationArticle } from '../../../documentation-article.ts';

export const metadata = {
  title: 'Guide',
  description:
    'How to install Cinder, load its styles, import components and theme them in a Svelte 5 application.',
  structuredData: documentationArticle('Cinder', 'Guide'),
} satisfies PageMetadata;
