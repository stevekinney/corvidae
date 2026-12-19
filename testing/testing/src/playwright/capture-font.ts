import type { LaunchOptions } from '@playwright/test';
import { resolve } from 'node:path';

import { browserChildEnvironment, environmentConfiguration } from '../environment-configuration.ts';

const FONTCONFIG_FILE = resolve(import.meta.dirname, 'fontconfig', 'fonts.conf');

/** Preserve configured launch options while selecting the renderer's bold-capable font. */
export function withBoldCapableFont(launchOptions: LaunchOptions): LaunchOptions {
  if (process.platform !== 'linux') return launchOptions;
  const inherited = browserChildEnvironment();
  return {
    ...launchOptions,
    env: { ...(launchOptions.env ?? inherited), FONTCONFIG_FILE },
  };
}

/** Apply the capture font only for visual rendering. */
export function withCaptureFont(launchOptions: LaunchOptions): LaunchOptions {
  if (environmentConfiguration().cinderVisualDiff !== 'capture') return launchOptions;
  return withBoldCapableFont(launchOptions);
}
