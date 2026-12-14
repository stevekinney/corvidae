import { CodexAppServerClient } from '@lostgradient/codex-app-server';

import type { StartCodexClient } from './codex-ports.ts';

/** Starts the real `codex app-server` process; a call that names no `start` of its own uses it. */
export const startCodexAppServer: StartCodexClient = (clientOptions) =>
  CodexAppServerClient.start(clientOptions);
