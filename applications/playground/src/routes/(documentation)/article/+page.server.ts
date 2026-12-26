import type { ServerLoadEvent } from '@lostgradient/velveteen/server';

import type { DocumentServices } from '../../../native-document-data.ts';

export function load({ platform }: ServerLoadEvent) {
  // The article's content is all in its component, so it needs what the typography page needs.
  return (platform as DocumentServices).loadTypography();
}
