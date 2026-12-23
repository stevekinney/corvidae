import type { PageMetadata } from '@lostgradient/velveteen/universal';
import type { Component } from 'svelte';

import { selectOverviewExample } from '../../../../component-page-overview-stage.ts';
import { documentationArticle } from '../../../../documentation-article.ts';
import { exampleLoaders } from '../../../../example-loaders.ts';
import type { ComponentDocumentData } from '../../../../native-document-data.ts';
import { humanizeComponentName } from '../../../../shell-app/humanize.ts';

export const metadata = (({ data }) => {
  const name = humanizeComponentName(data.componentName);
  return {
    title: { absolute: `${name} — Cinder component documentation` },
    description: `${name} component documentation for Cinder, including live examples and a complete props reference.`,
    structuredData: documentationArticle(name, name),
  };
}) satisfies PageMetadata<ComponentDocumentData>;

export async function load({ data }: { data: Record<string, unknown> }) {
  const page = data as ComponentDocumentData;
  const featured = selectOverviewExample(page.examples, page.snapshot || page.preview);
  const loader =
    featured === undefined
      ? undefined
      : exampleLoaders[page.componentName]?.scenarios[featured.scenario];
  const version =
    featured === undefined
      ? undefined
      : page.exampleVersions?.[`${page.exampleOwner ?? page.componentName}/${featured.scenario}`];
  const module = (await loader?.(version)) as { default: Component } | undefined;
  return { ...page, overviewComponent: module?.default };
}
