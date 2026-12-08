import type { RequestEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../native-document-data.ts';

export function GET({ url, params, platform }: RequestEvent) {
  return (platform as DocumentServices).endpoints.redirectComponent(
    url,
    String(params['componentName'] ?? ''),
  );
}
