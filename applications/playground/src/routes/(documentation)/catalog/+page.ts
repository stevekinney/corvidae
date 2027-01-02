import type { PageMetadata } from '@lostgradient/velveteen/universal';

import { documentationArticle } from '../../../documentation-article.ts';

export const metadata = {
  title: 'Component catalog',
  description: 'Compare Cinder components by what you want to build.',
  structuredData: documentationArticle('Cinder', 'Component catalog'),
} satisfies PageMetadata;
