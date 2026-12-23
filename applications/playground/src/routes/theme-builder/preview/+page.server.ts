import type { ServerLoadEvent } from '@lostgradient/velveteen/server';
import type { DocumentServices } from '../../../native-document-data.ts';

export function load({ platform }: ServerLoadEvent) {
  const services = platform as DocumentServices;
  return {
    liveReload: services.liveReload(),
    liveRevision: services.liveRevision(),
    exampleVersions: services.exampleVersions(),
  };
}
