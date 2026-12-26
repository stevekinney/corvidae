import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { CodexAppServerClient } from './client.ts';
import { startFakeDaemon, type FakeDaemon } from './fake-managed-daemon.test-support.ts';
import { CODEX_WORKSPACE_SANDBOX_POLICY, type ThreadStartParams } from './index.ts';

/** Runs `body` against an in-process server on a Unix socket, then closes the server. */
async function withDaemon(body: (daemon: FakeDaemon) => Promise<void>): Promise<void> {
  const daemon = await startFakeDaemon();
  try {
    await body(daemon);
  } finally {
    await daemon.close();
  }
}

const REFUSED = [
  { sandbox: 'workspace-write' },
  { sandbox: 'read-only' },
  { sandbox: null },
  { config: { sandbox_mode: 'workspace-write' } },
  { config: { sandbox_workspace_write: { network_access: true } } },
  { config: { 'sandbox_workspace_write.network_access': true } },
  { config: { default_permissions: 'open' } },
  { config: { permissions: {} } },
  { config: { 'permissions.open.filesystem': {} } },
  { config: { projects: {} } },
  { config: { 'projects."/work".trust_level': 'trusted' } },
  { config: { '"projects"': {} } },
  { toJSON: () => ({ sandbox: 'workspace-write' }) },
];

const win32 = process.platform === 'win32';

describe.skipIf(win32)('thread-level sandbox settings', () => {
  // spawn-free: the client connects to the in-process server over its Unix socket.
  test.each(['thread/start', 'thread/resume', 'thread/fork'])(
    '%s refuses them before sending anything',
    (method) =>
      withDaemon(async (daemon) => {
        await using client = await CodexAppServerClient.start({ unixSocket: daemon.socket });
        for (const params of REFUSED) {
          const refused = await rejectionOf(client.request(method, params));
          expect(refused).toBeInstanceOf(TypeError);
        }
        expect(daemon.requests).toEqual([]);
      }),
  );

  // spawn-free: the client connects to the in-process server over its Unix socket.
  test('the typed helpers refuse them too, and pass everything else', () =>
    withDaemon(async (daemon) => {
      await using client = await CodexAppServerClient.start({ unixSocket: daemon.socket });
      const smuggled = { sandbox: 'workspace-write' } as unknown as ThreadStartParams;
      expect(await rejectionOf(client.startThread(smuggled))).toBeInstanceOf(TypeError);
      expect(await rejectionOf(client.resumeThread('a', smuggled as never))).toBeInstanceOf(
        TypeError,
      );
      expect(await rejectionOf(client.forkThread('a', smuggled as never))).toBeInstanceOf(
        TypeError,
      );
      await client.startThread({ cwd: '/work', config: { model_reasoning_effort: 'low' } });
      expect(daemon.requests).toEqual([
        {
          method: 'thread/start',
          params: { cwd: '/work', config: { model_reasoning_effort: 'low' } },
        },
      ]);
    }));

  // spawn-free: the client connects to the in-process server over its Unix socket.
  test('a turn carries the policy its caller passes', () =>
    withDaemon(async (daemon) => {
      await using client = await CodexAppServerClient.start({ unixSocket: daemon.socket });
      const thread = await client.startThread();
      await thread.startTurn('one', { sandboxPolicy: CODEX_WORKSPACE_SANDBOX_POLICY });
      await thread.startTurn('two', { sandboxPolicy: { type: 'readOnly', networkAccess: false } });
      expect(
        daemon.requests
          .filter(({ method }) => method === 'turn/start')
          .map(({ params }) => params['sandboxPolicy']),
      ).toEqual([
        {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
        { type: 'readOnly', networkAccess: false },
      ]);
    }));
});

describe('command-line settings', () => {
  // spawn-free: start refuses these before it opens the socket or any child.
  test.each([
    { extraArguments: ['-c', 'sandbox_mode="workspace-write"'] },
    { extraArguments: ['--config', 'sandbox_workspace_write.network_access=true'] },
    { extraArguments: ['--config=default_permissions="open"'] },
    { extraArguments: ['-cpermissions.open.filesystem={}'] },
    { extraArguments: ['-c', 'projects."/work".trust_level="trusted"'] },
  ])('client start refuses $extraArguments', async ({ extraArguments }) => {
    const refused = await rejectionOf(
      CodexAppServerClient.start({ unixSocket: '/nonexistent.sock', extraArguments }),
    );
    expect(refused).toBeInstanceOf(TypeError);
  });

  // spawn-free: the client connects to the in-process server over its Unix socket.
  test.skipIf(win32)('the environment exclusion still passes', () =>
    withDaemon(async (daemon) => {
      await using client = await CodexAppServerClient.start({
        unixSocket: daemon.socket,
        extraArguments: ['-c', 'shell_environment_policy.exclude=["ACCESS_TOKEN"]'],
      });
      expect(client.server.version).toBeString();
    }),
  );
});
