import type { RequestEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../native-document-data.ts';

export const trailingSlash = 'ignore';

export function GET({ params, platform }: RequestEvent) {
  return (platform as DocumentServices).endpoints.styles(String(params['file'] ?? ''));
}
