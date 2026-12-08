import type { ServerLoadEvent } from '@lostgradient/velveteen/server';

import { readEnvironmentConfiguration } from '../../environment-configuration.ts';
import { themeBuilderMetadata } from '../../theme-builder-page.ts';

export function load({ url }: ServerLoadEvent) {
  return {
    metadata: themeBuilderMetadata(readEnvironmentConfiguration().playgroundBaseUrl ?? url.origin),
  };
}
