/**
 * Every scenario starts the scripted fake App Server as a real child process, so each runs at
 * module scope (see `scenario.test-support.ts`) and reports from a test of the same name. The
 * fake reports the arguments and environment it was started with.
 */
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { CodexAppServerClient } from './client.ts';
import type { CodexCredential } from './credential.ts';
import { everythingShown, leaksPartOf } from './error-text.test-support.ts';
import {
  CodexCredentialError,
  CodexProcessExitedError,
  CodexRequestError,
  CodexRequestTimeoutError,
  CodexVersionError,
} from './errors.ts';
import { fakeEnvironment, startFakeClient } from './fake-client.test-support.ts';
import { ManualTimers } from './manual-timers.test-support.ts';
import { reportScenarios, scenario } from './scenario.test-support.ts';
import { withTemporaryDirectory } from './test-environment-configuration.ts';

const SENTINEL = 'sentinel-token-5c0f7e2a';

interface Reported {
  readonly arguments: string[];
  readonly environment: Record<string, string>;
}

async function reported(client: CodexAppServerClient): Promise<Reported> {
  const { arguments: argumentList } = await client.request<{ arguments: string[] }>(
    'fake/arguments',
  );
  const { environment } = await client.request<{ environment: Record<string, string> }>(
    'fake/environment',
  );
  return { arguments: argumentList, environment };
}

function planCredential(token = SENTINEL): CodexCredential {
  return { kind: 'plan-token', token: () => token };
}

const PLAN_ARGUMENTS = [
  '-c',
  'model_provider="openai_chatgpt_plan"',
  '-c',
  'model_providers.openai_chatgpt_plan.name="ChatGPT plan"',
  '-c',
  'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"',
  '-c',
  'model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"',
  '-c',
  'model_providers.openai_chatgpt_plan.wire_api="responses"',
  '-c',
  'model_providers.openai_chatgpt_plan.requires_openai_auth=false',
  '-c',
  'model_providers.openai_chatgpt_plan.supports_websockets=false',
];

const API_KEY_ARGUMENTS = [
  '-c',
  'model_provider="openai_api_key"',
  '-c',
  'model_providers.openai_api_key.name="OpenAI API key"',
  '-c',
  'model_providers.openai_api_key.base_url="https://api.openai.com/v1"',
  '-c',
  'model_providers.openai_api_key.env_key="OPENAI_API_KEY"',
  '-c',
  'model_providers.openai_api_key.wire_api="responses"',
  '-c',
  'model_providers.openai_api_key.requires_openai_auth=false',
  '-c',
  'model_providers.openai_api_key.supports_websockets=false',
];

async function countProcesses(marker: string): Promise<number> {
  const table = await runWithHangGuard(['ps', '-axo', 'pid=,command=']);
  return table.stdout
    .toString()
    .split('\n')
    .filter((line) => line.includes(marker)).length;
}

await scenario(
  'a plan token starts the child with ACCESS_TOKEN and the plan provider after extraArguments',
  async ({ start }) => {
    const { client } = await start({
      credential: planCredential(),
      extraArguments: ['--marker-extra'],
    });
    const { arguments: argumentList, environment } = await reported(client);
    expect(argumentList).toEqual(['app-server', '--marker-extra', ...PLAN_ARGUMENTS]);
    expect(environment['ACCESS_TOKEN']).toBe(SENTINEL);
    expect(environment['OPENAI_API_KEY']).toBeUndefined();
    // The token is never on the command line, where every user of the host could read it.
    expect(JSON.stringify(argumentList)).not.toContain(SENTINEL);
  },
);

await scenario(
  'an API key starts the child with OPENAI_API_KEY and its own provider',
  async (context) => {
    const { client } = await context.start({
      credential: { kind: 'api-key', token: async () => SENTINEL },
    });
    const { arguments: argumentList, environment } = await reported(client);
    expect(argumentList).toEqual(['app-server', ...API_KEY_ARGUMENTS]);
    expect(environment['OPENAI_API_KEY']).toBe(SENTINEL);
    expect(environment['ACCESS_TOKEN']).toBeUndefined();
    expect(JSON.stringify(argumentList)).not.toContain(SENTINEL);
  },
);

await scenario(
  'a credential replaces the same variable in the caller environment',
  async ({ start }) => {
    const { client } = await start({
      credential: planCredential(),
      environment: fakeEnvironment({ ACCESS_TOKEN: 'from-the-caller', KEPT: 'yes' }),
    });
    const { environment } = await reported(client);
    expect(environment['ACCESS_TOKEN']).toBe(SENTINEL);
    expect(environment['KEPT']).toBe('yes');
  },
);

await scenario(
  'the token function is called once per start, and a throw fails as CodexCredentialError with no child spawned',
  async () => {
    const cause = new Error('the vault is closed');
    let calls = 0;
    const error = await rejectionOf(
      CodexAppServerClient.start({
        // Were a child spawned, the missing binary would fail first with a different error.
        executable: 'codex-binary-that-does-not-exist',
        credential: {
          kind: 'plan-token',
          token: () => {
            calls += 1;
            throw cause;
          },
        },
      }),
    );
    expect(error).toBeInstanceOf(CodexCredentialError);
    expect((error as CodexCredentialError).cause).toBe(cause);
    expect(calls).toBe(1);
  },
);

await scenario(
  'an empty string token fails as CodexCredentialError with no child spawned',
  async () => {
    const error = await rejectionOf(
      CodexAppServerClient.start({
        executable: 'codex-binary-that-does-not-exist',
        credential: { kind: 'api-key', token: () => '' },
      }),
    );
    expect(error).toBeInstanceOf(CodexCredentialError);
  },
);

await scenario(
  'a non-string token fails as CodexCredentialError with no child spawned',
  async () => {
    for (const value of [42, null, undefined, { token: SENTINEL }]) {
      const error = await rejectionOf(
        CodexAppServerClient.start({
          executable: 'codex-binary-that-does-not-exist',
          credential: { kind: 'api-key', token: () => value as unknown as string },
        }),
      );
      expect(error).toBeInstanceOf(CodexCredentialError);
      // A value of the wrong type may still be a secret: it is never echoed.
      expect(everythingShown(error)).not.toContain(SENTINEL);
    }
  },
);

await scenario(
  'extra arguments that set model_provider or model_providers.* are a TypeError with a credential',
  async () => {
    for (const extraArguments of [
      ['-c', 'model_provider="other"'],
      ['--config', 'model_providers.other.name="Other"'],
    ]) {
      let calls = 0;
      const error = await rejectionOf(
        CodexAppServerClient.start({
          executable: 'codex-binary-that-does-not-exist',
          extraArguments,
          credential: {
            kind: 'plan-token',
            token: () => {
              calls += 1;
              return SENTINEL;
            },
          },
        }),
      );
      expect(error).toBeInstanceOf(TypeError);
      // The options are checked before the token is asked for.
      expect(calls).toBe(0);
    }
  },
);

await scenario(
  'with a credential and no codexHome the client makes a home, reuses it across restarts and removes it on close',
  async ({ start }) => {
    const { client } = await start({ credential: planCredential() });
    const first = await reported(client);
    const home = first.environment['CODEX_HOME'];
    expect(home).toBeDefined();
    expect(existsSync(home ?? '')).toBe(true);
    await client.restart();
    const second = await reported(client);
    expect(second.environment['CODEX_HOME']).toBe(home);
    expect(existsSync(home ?? '')).toBe(true);
    await client.close();
    expect(existsSync(home ?? '')).toBe(false);
  },
);

await scenario(
  'a caller codexHome becomes CODEX_HOME with or without a credential and is never removed',
  async ({ scratch, start }) => {
    const home = await mkdtemp(join(scratch, 'caller-home-'));
    const plain = await start({ codexHome: home });
    const plainReport = await reported(plain.client);
    expect(plainReport.environment['CODEX_HOME']).toBe(home);
    await plain.client.close();
    expect(existsSync(home)).toBe(true);

    const credentialed = await start({ codexHome: home, credential: planCredential() });
    const before = await reported(credentialed.client);
    expect(before.environment['CODEX_HOME']).toBe(home);
    await credentialed.client.restart();
    const after = await reported(credentialed.client);
    expect(after.environment['CODEX_HOME']).toBe(home);
    await credentialed.client.close();
    expect(existsSync(home)).toBe(true);
    await rm(home, { recursive: true, force: true });
  },
);

await scenario('a start that fails removes the home it made', async ({ scratch }) => {
  // The client makes its home under the temporary directory; point that at the scenario's own.
  await withTemporaryDirectory(scratch, async () => {
    // A start that succeeds makes its home there, so the empty listing below proves a removal.
    const { client } = await startFakeClient({ credential: planCredential() });
    const { environment } = await reported(client);
    expect(environment['CODEX_HOME']?.startsWith(scratch)).toBe(true);
    expect(await readdir(scratch)).toHaveLength(1);
    await client.close();
    expect(await readdir(scratch)).toEqual([]);

    const error = await rejectionOf(
      startFakeClient({
        credential: { kind: 'plan-token', token: () => `${SENTINEL}-fail-handshake` },
      }),
    );
    expect(error).toBeInstanceOf(CodexRequestError);
    expect(await readdir(scratch)).toEqual([]);
  });
});

await scenario(
  'a restart uses the options as they were at start, whatever the caller changed since',
  async ({ start }) => {
    const extraArguments = ['--marker-extra'];
    const credential = { kind: 'plan-token', token: () => SENTINEL } as {
      kind: 'plan-token';
      token: () => string;
    };
    const { client } = await start({ credential, extraArguments });
    extraArguments.push('-c', 'model_provider="swapped"');
    credential.token = () => 'swapped-token';
    await client.restart();
    const { arguments: argumentList, environment } = await reported(client);
    expect(argumentList).toEqual(['app-server', '--marker-extra', ...PLAN_ARGUMENTS]);
    expect(environment['ACCESS_TOKEN']).toBe(SENTINEL);
  },
);

await scenario(
  'a credential that is a class instance keeps its methods and its receiver',
  async ({ start }) => {
    class Vault {
      readonly kind = 'plan-token' as const;
      readonly #secret = SENTINEL;
      token(): string {
        return this.#secret;
      }
    }
    const { client } = await start({ credential: new Vault() });
    await client.restart();
    const { environment } = await reported(client);
    expect(environment['ACCESS_TOKEN']).toBe(SENTINEL);
  },
);

await scenario(
  'readAccount reports no account and readRateLimits is refused when a credential is supplied',
  async ({ start }) => {
    const { client } = await start({ credential: planCredential() });
    const account = await client.readAccount();
    expect(account.account).toBeNull();
    expect(account.requiresOpenaiAuth).toBe(false);
    const error = await rejectionOf(client.readRateLimits());
    expect(error).toBeInstanceOf(CodexRequestError);
    expect((error as CodexRequestError).code).toBe(-32600);
    expect((error as CodexRequestError).method).toBe('account/rateLimits/read');
  },
);

await scenario(
  'a request the fake never answers rejects with CodexRequestTimeoutError, and the client stays usable',
  async ({ start }) => {
    const timers = new ManualTimers();
    const { client } = await start({
      unanswered: ['thread/start'],
      timers,
      requestTimeoutMilliseconds: 1234,
    });
    const starting = rejectionOf(client.startThread());
    await waitUntil(() => timers.delays.includes(1234), { message: 'the thread/start limit' });
    timers.fire(1234);
    const error = await starting;
    expect(error).toBeInstanceOf(CodexRequestTimeoutError);
    expect((error as CodexRequestTimeoutError).method).toBe('thread/start');
    expect((error as CodexRequestTimeoutError).timeoutMilliseconds).toBe(1234);

    const environment = await client.request<{ environment: Record<string, string> }>(
      'fake/environment',
    );
    expect(Object.keys(environment.environment)).toContain('PATH');

    // A limit named on the request replaces the client's.
    const named = rejectionOf(client.startThread({}, { timeoutMilliseconds: 77 }));
    await waitUntil(() => timers.delays.includes(77), { message: 'the named limit' });
    timers.fire(77);
    expect(((await named) as CodexRequestTimeoutError).timeoutMilliseconds).toBe(77);
  },
);

await scenario(
  'an unanswered initialize fails start with CodexRequestTimeoutError and ends the child',
  async () => {
    const marker = `marker-${randomUUID()}`;
    const timers = new ManualTimers();
    const starting = rejectionOf(
      startFakeClient({ unanswered: ['initialize'], timers, extraArguments: [marker] }),
    );
    await waitUntil(() => timers.delays.length === 1, { message: 'the initialize limit' });
    expect(timers.delays).toEqual([60_000]);
    timers.fire();
    const error = await starting;
    expect(error).toBeInstanceOf(CodexRequestTimeoutError);
    expect((error as CodexRequestTimeoutError).method).toBe('initialize');
    expect(await countProcesses(marker)).toBe(0);
  },
);

await scenario(
  'a request limit that is not a positive finite number is a TypeError at start',
  async () => {
    for (const requestTimeoutMilliseconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = await rejectionOf(
        CodexAppServerClient.start({
          executable: 'codex-binary-that-does-not-exist',
          requestTimeoutMilliseconds,
        }),
      );
      expect(error).toBeInstanceOf(TypeError);
    }
  },
);

await scenario(
  'standard-error diagnostics and the exit error show [redacted] for the token',
  async ({ start }) => {
    const { client, diagnostics } = await start({ credential: planCredential() });
    await client.request('fake/stderr', { text: `the token is ${SENTINEL} today\n` });
    await waitUntil(
      () =>
        diagnostics.some(
          (entry) => entry.kind === 'standard-error' && entry.text.includes('[redacted]'),
        ),
      { message: 'the redacted standard error' },
    );
    const exited = rejectionOf(client.request('fake/exit'));
    const error = await exited;
    expect(error).toBeInstanceOf(CodexProcessExitedError);
    expect(JSON.stringify(diagnostics)).not.toContain(SENTINEL);
    expect(everythingShown(error)).not.toContain(SENTINEL);
    expect((error as CodexProcessExitedError).standardErrorTail).toContain(
      'the token is [redacted] today',
    );
    await client.closed;
  },
);

await scenario(
  'the exit error tail keeps no piece of the token when the 4096 character cut falls inside it',
  async ({ start }) => {
    const { client, diagnostics } = await start({ credential: planCredential() });
    // The last 4096 characters begin 8 characters before the end of the token.
    await client.request('fake/stderr', { text: `${SENTINEL}${'x'.repeat(4096 - 8)}` });
    const error = await rejectionOf(client.request('fake/exit'));
    expect(error).toBeInstanceOf(CodexProcessExitedError);
    const { standardErrorTail } = error as CodexProcessExitedError;
    expect(standardErrorTail.length).toBeLessThanOrEqual(4096);
    expect(standardErrorTail).toContain('xxxx');
    expect(leaksPartOf(everythingShown(error), SENTINEL)).toBe(false);
    expect(leaksPartOf(JSON.stringify(diagnostics), SENTINEL)).toBe(false);
  },
);

await scenario(
  'a token written twice leaves no piece in the exit error tail when the cut reaches back into the first copy',
  async ({ start }) => {
    const { client, diagnostics } = await start({ credential: planCredential() });
    // Redacting shortens the text: sized so a raw window cut 5 characters into the first copy
    // would, once redacted, still reach 9 characters of it.
    const filler = 'x'.repeat(4000 - SENTINEL.length);
    await client.request('fake/stderr', {
      text: `${SENTINEL}${filler}${SENTINEL}${'y'.repeat(100)}`,
    });
    const error = await rejectionOf(client.request('fake/exit'));
    expect(error).toBeInstanceOf(CodexProcessExitedError);
    expect(leaksPartOf((error as CodexProcessExitedError).standardErrorTail, SENTINEL)).toBe(false);
    expect(leaksPartOf(everythingShown(error), SENTINEL)).toBe(false);
    expect(leaksPartOf(JSON.stringify(diagnostics), SENTINEL)).toBe(false);
  },
);

await scenario(
  'a token split across two standard error chunks is redacted in the diagnostics and the tail',
  async ({ start }) => {
    const { client, diagnostics } = await start({ credential: planCredential() });
    const cut = 9;
    await client.request('fake/stderr', { text: `the token is ${SENTINEL.slice(0, cut)}` });
    await waitUntil(
      () =>
        diagnostics.some(
          (entry) => entry.kind === 'standard-error' && entry.text === 'the token is ',
        ),
      { message: 'the first chunk to be shown, without the held piece of the token' },
    );
    await client.request('fake/stderr', { text: `${SENTINEL.slice(cut)} done\n` });
    const error = await rejectionOf(client.request('fake/exit'));
    expect(leaksPartOf(JSON.stringify(diagnostics), SENTINEL)).toBe(false);
    expect((error as CodexProcessExitedError).standardErrorTail).toContain(
      'the token is [redacted] done',
    );
  },
);

await scenario(
  'a token in a notification method or in the server user agent reaches no diagnostic or error',
  async ({ start }) => {
    const { client, diagnostics } = await start({ credential: planCredential() });
    await client.request('fake/emit', {
      messages: [
        { method: `bogus/${SENTINEL}`, params: { threadId: 'unknown-thread' } },
        { method: `thread/status/changed`, params: { threadId: `thread-${SENTINEL}` } },
      ],
    });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(leaksPartOf(JSON.stringify(diagnostics), SENTINEL)).toBe(false);

    // The server's user agent echoes the client name; here that name is the token.
    const error = await rejectionOf(
      startFakeClient({
        version: '0.173.9',
        credential: planCredential(),
        clientInfo: { name: SENTINEL, version: '1.0.0' },
      }),
    );
    expect(error).toBeInstanceOf(CodexVersionError);
    expect(leaksPartOf(everythingShown(error), SENTINEL)).toBe(false);
  },
);

await scenario(
  'the token appears in no error, diagnostic or argument across the credential, timeout and handshake failures',
  async ({ start }) => {
    const diagnostics: unknown[] = [];
    const credentialError = await rejectionOf(
      CodexAppServerClient.start({
        executable: 'codex-binary-that-does-not-exist',
        credential: {
          kind: 'plan-token',
          // A secret of the wrong type: the error says what was wrong, never what it was.
          token: () => ({ secret: SENTINEL }) as unknown as string,
        },
      }),
    );
    expect(credentialError).toBeInstanceOf(CodexCredentialError);
    expect(everythingShown(credentialError)).not.toContain(SENTINEL);

    const timers = new ManualTimers();
    const { client } = await start({
      credential: planCredential(),
      unanswered: ['thread/start'],
      timers,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const starting = rejectionOf(client.startThread());
    await waitUntil(() => timers.delays.length === 1, { message: 'the limit' });
    timers.fire();
    expect(everythingShown(await starting)).not.toContain(SENTINEL);
    expect(JSON.stringify(diagnostics)).not.toContain(SENTINEL);
    const { arguments: argumentList } = await reported(client);
    expect(JSON.stringify(argumentList)).not.toContain(SENTINEL);
  },
);

await scenario(
  'a token in a notification held while a turn starts is redacted when the child exits and it is reported',
  async ({ start }) => {
    const { client, diagnostics } = await start({
      credential: planCredential(),
      unanswered: ['turn/start'],
    });
    const thread = await client.startThread();
    const starting = rejectionOf(thread.startTurn('hello'));
    await client.request('fake/emit', {
      messages: [
        {
          method: 'item/started',
          params: { threadId: thread.id, turnId: `turn-${SENTINEL}`, item: {} },
        },
      ],
    });
    await rejectionOf(client.request('fake/exit'));
    await starting;
    await waitUntil(() => diagnostics.some((entry) => entry.kind === 'unrouted-notification'), {
      message: 'the held notification to be reported',
    });
    expect(leaksPartOf(JSON.stringify(diagnostics), SENTINEL)).toBe(false);
  },
);

reportScenarios();
