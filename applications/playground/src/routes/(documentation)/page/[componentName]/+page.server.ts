import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../../native-document-data.ts';

export async function load({ url, params, platform }: ServerLoadEvent) {
  const name = params['componentName'];
  if (typeof name !== 'string') error(404, 'Component not found');
  const data = await (platform as DocumentServices).loadComponent(url, name);
  if (data === null) error(404, 'Component not found');
  return data;
}
