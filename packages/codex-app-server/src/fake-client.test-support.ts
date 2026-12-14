import { CodexAppServerClient, startClientInternal, type CodexAppServerOptions } from './client.ts';
import type { CodexTimers } from './connection.ts';
import type { CodexDiagnostic } from './diagnostics.ts';
import { fakeEnvironment } from './test-environment-configuration.ts';

export const FAKE_APP_SERVER = new URL('./fake-app-server.test-support.ts', import.meta.url)
  .pathname;

export interface FakeClientOptions extends Omit<
  CodexAppServerOptions,
  'executable' | 'prefixArguments'
> {
  /** The release the fake reports. */
  readonly version?: string;
  /** A file the fake appends each received method to. */
  readonly logPath?: string;
  /** Methods the fake never answers. */
  readonly unanswered?: readonly string[];
  /** The clock behind request time limits. */
  readonly timers?: CodexTimers;
  /** Held after a restart's new child spawns, before the client takes it over. */
  readonly afterRestartSpawn?: () => Promise<void>;
}

export { fakeEnvironment };

export interface FakeClient {
  readonly client: CodexAppServerClient;
  readonly diagnostics: CodexDiagnostic[];
}

/** Starts a client on the scripted fake App Server instead of the real binary. */
export async function startFakeClient(options: FakeClientOptions = {}): Promise<FakeClient> {
  const { version, logPath, unanswered, timers, afterRestartSpawn, environment, ...rest } = options;
  const diagnostics: CodexDiagnostic[] = [];
  const startOptions: CodexAppServerOptions = {
    ...rest,
    executable: process.execPath,
    prefixArguments: [FAKE_APP_SERVER],
    environment:
      environment ??
      fakeEnvironment({
        ...(version === undefined ? {} : { FAKE_CODEX_VERSION: version }),
        ...(logPath === undefined ? {} : { FAKE_LOG_PATH: logPath }),
        ...(unanswered === undefined ? {} : { FAKE_UNANSWERED: unanswered.join(',') }),
      }),
    onDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
      options.onDiagnostic?.(diagnostic);
    },
  };
  const client =
    timers === undefined && afterRestartSpawn === undefined
      ? await CodexAppServerClient.start(startOptions)
      : await startClientInternal(startOptions, {
          ...(timers === undefined ? {} : { timers }),
          ...(afterRestartSpawn === undefined ? {} : { afterRestartSpawn }),
        });
  return { client, diagnostics };
}
