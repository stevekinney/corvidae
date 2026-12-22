import type { ServerLoadEvent } from '@lostgradient/velveteen/server';
import type { DocumentServices } from '../../../native-document-data.ts';

export function load({ platform }: ServerLoadEvent) {
  return { liveReload: (platform as DocumentServices).liveReload() };
}
