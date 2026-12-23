import { sitemap } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../native-document-data.ts';

export const GET = sitemap({
  entries: async ({ platform }) => {
    const components = await (platform as DocumentServices).documentedComponents();
    return components.map((name) => `/page/${name}`);
  },
});
