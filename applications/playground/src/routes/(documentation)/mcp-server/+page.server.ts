import type { ServerLoadEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../native-document-data.ts';

export function load({ url, platform }: ServerLoadEvent) {
  return (platform as DocumentServices).loadMcpServer(url);
}
