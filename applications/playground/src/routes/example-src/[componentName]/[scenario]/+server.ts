import type { RequestEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../../native-document-data.ts';

export function GET({ params, platform }: RequestEvent) {
  return (platform as DocumentServices).endpoints.exampleSource(
    String(params['componentName'] ?? ''),
    String(params['scenario'] ?? ''),
  );
}
