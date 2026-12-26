import type { PageMetadata } from '@lostgradient/velveteen/universal';

import { documentationArticle } from '../../../documentation-article.ts';

export const metadata = {
  title: 'Article',
  description:
    'A long article in plain HTML, styled by Cinder’s article class: headings, lists, code, tables, figures and footnotes.',
  structuredData: documentationArticle('Cinder', 'Article'),
} satisfies PageMetadata;
