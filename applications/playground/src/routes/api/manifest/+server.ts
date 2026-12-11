import type { RequestEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../native-document-data.ts';

export function GET({ url, platform }: RequestEvent) {
  return (platform as DocumentServices).endpoints.manifests(url);
}
