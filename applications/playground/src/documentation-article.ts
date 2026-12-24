import type { StructuredDataContext } from '@lostgradient/velveteen/universal';

/** The schema.org article and breadcrumb of one documentation page, `about` a piece of software. */
export function documentationArticle(about: string, breadcrumb: string) {
  return ({ origin, canonical, siteName, title, description, image }: StructuredDataContext) => [
    {
      '@type': 'TechArticle',
      '@id': `${canonical}#documentation`,
      headline: title,
      description,
      url: canonical,
      mainEntityOfPage: canonical,
      image,
      about: { '@type': 'SoftwareApplication', name: about },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: siteName, item: `${origin}/` },
        { '@type': 'ListItem', position: 2, name: breadcrumb, item: canonical },
      ],
    },
  ];
}
