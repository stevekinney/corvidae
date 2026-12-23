import type { RequestEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../native-document-data.ts';

export function GET({ platform, url }: RequestEvent) {
  return (platform as DocumentServices).endpoints.events(url);
}
