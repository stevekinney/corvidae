import type { PageMetadata } from '@lostgradient/velveteen/universal';

import { documentationArticle } from '../../../documentation-article.ts';

export const metadata = {
  title: 'Typography',
  description:
    'Cinder’s type roles: the application roles for working screens, and the reading roles for long articles.',
  structuredData: documentationArticle('Cinder', 'Typography'),
} satisfies PageMetadata;
