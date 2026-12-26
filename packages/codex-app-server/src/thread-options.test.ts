import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { CodexAppServerClient } from './client.ts';
import { startFakeDaemon, type FakeDaemon } from './fake-managed-daemon.test-support.ts';
import { CODEX_WORKSPACE_SANDBOX_POLICY, type ThreadStartParams } from './index.ts';

// spawn-free: the client connects to the in-process server over its Unix socket.
async function connected(
  body: (client: CodexAppServerClient, daemon: FakeDaemon) => Promise<void>,
): Promise<void> {
  const daemon = await startFakeDaemon();
  const client = await CodexAppServerClient.start({ unixSocket: daemon.socket });
  try {
    await body(client, daemon);
  } finally {
    await client.close();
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
  test.each(['thread/start', 'thread/resume', 'thread/fork'])(
    '%s refuses them before sending anything',
    (method) =>
      connected(async (client, daemon) => {
        for (const params of REFUSED) {
          const refused = await rejectionOf(client.request(method, params));
          expect(refused).toBeInstanceOf(TypeError);
        }
        expect(daemon.requests).toEqual([]);
      }),
  );

  test('the typed helpers refuse them too, and pass everything else', () =>
    connected(async (client, daemon) => {
      const smuggled = { sandbox: 'workspace-write' } as unknown as ThreadStartParams;
      expect(await rejectionOf(client.startThread(smuggled))).toBeInstanceOf(TypeError);
      expect(await rejectionOf(client.resumeThread('a', smuggled))).toBeInstanceOf(TypeError);
      expect(await rejectionOf(client.forkThread('a', smuggled))).toBeInstanceOf(TypeError);
      await client.startThread({ cwd: '/work', config: { model_reasoning_effort: 'low' } });
      expect(daemon.requests).toEqual([
        {
          method: 'thread/start',
          params: { cwd: '/work', config: { model_reasoning_effort: 'low' } },
        },
      ]);
    }));

  test('a turn carries the policy its caller passes', () =>
    connected(async (client, daemon) => {
      const thread = await client.startThread();
      await thread.startTurn('one', { sandboxPolicy: CODEX_WORKSPACE_SANDBOX_POLICY });
      await thread.startTurn('two', {
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      });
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
  test.each([
    ['-c', 'sandbox_mode="workspace-write"'],
    ['--config', 'sandbox_workspace_write.network_access=true'],
    ['--config=default_permissions="open"'],
    ['-cpermissions.open.filesystem={}'],
    ['-c', 'projects."/work".trust_level="trusted"'],
  ])('client start refuses %s %s', async (...extraArguments) => {
    const refused = await rejectionOf(
      CodexAppServerClient.start({ unixSocket: '/nonexistent.sock', extraArguments }),
    );
    expect(refused).toBeInstanceOf(TypeError);
  });

  test.skipIf(win32)('the environment exclusion still passes', async () => {
    const daemon = await startFakeDaemon();
    try {
      const client = await CodexAppServerClient.start({
        unixSocket: daemon.socket,
        extraArguments: [
          '-c',
          'shell_environment_policy.exclude=["ACCESS_TOKEN","OPENAI_API_KEY"]',
        ],
      });
      await client.close();
    } finally {
      await daemon.close();
    }
  });
});
