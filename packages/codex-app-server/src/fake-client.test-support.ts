import { CodexAppServerClient, type CodexAppServerOptions } from './client.ts';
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
}

export { fakeEnvironment };

export interface FakeClient {
  readonly client: CodexAppServerClient;
  readonly diagnostics: CodexDiagnostic[];
}

/** Starts a client on the scripted fake App Server instead of the real binary. */
export async function startFakeClient(options: FakeClientOptions = {}): Promise<FakeClient> {
  const { version, logPath, environment, ...rest } = options;
  const diagnostics: CodexDiagnostic[] = [];
  const client = await CodexAppServerClient.start({
    ...rest,
    executable: process.execPath,
    prefixArguments: [FAKE_APP_SERVER],
    environment:
      environment ??
      fakeEnvironment({
        ...(version === undefined ? {} : { FAKE_CODEX_VERSION: version }),
        ...(logPath === undefined ? {} : { FAKE_LOG_PATH: logPath }),
      }),
    onDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
      options.onDiagnostic?.(diagnostic);
    },
  });
  return { client, diagnostics };
}
