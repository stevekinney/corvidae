/**
 * COR-3235: the recorded canary scan. Every token the issuer handed out, and the signed-in account's
 * identifiers, are searched for in what every caller was answered, everything the host logged or
 * printed, and every file the home holds. The holder's own sign-in status names their email, which
 * is the one answer that may.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, spyOn, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

/** Everything written to the console or the process's own streams while `work` runs. */
async function printedBy(work: () => Promise<void>): Promise<string> {
  const printed: string[] = [];
  const keep = (...parts: unknown[]) => {
    printed.push(parts.map((part) => Bun.inspect(part)).join(' '));
  };
  const spies = [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      spyOn(console, name).mockImplementation(keep),
    ),
    ...[process.stdout, process.stderr].map((stream) =>
      spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
        printed.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
        return true;
      }),
    ),
  ];
  try {
    await work();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return printed.join('\n');
}

/** Each file under `directory`, as the bytes it holds. */
async function filesUnder(directory: string): Promise<Array<readonly [string, string]>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const bytes = await readFile(path);
        return [path, bytes.toString('latin1')] as const;
      }),
  );
}

describe('the plan’s tokens and account identifiers', () => {
  test('are in no answer, log line, record or stored file', async () => {
    const answers: string[] = [];
    let workspace!: Awaited<ReturnType<typeof sharedWorkspace>>;

    const printed = await printedBy(async () => {
      workspace = await sharedWorkspace();
      const rpc = async (actor: string, method: string, params: object = {}) => {
        const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        });
        answers.push(reply.text);
        return reply.text;
      };
      await workspace.signIn('admin');
      for (const actor of ['admin', 'bob', 'other-admin']) {
        const stream = await workspace.run(actor);
        answers.push(stream);
        const runId = /"runId":"(run-[\w-]+)","sessionId":"(session-[\w-]+)"/u.exec(stream);
        expect(runId, stream).not.toBeNull();
        const [, run, session] = runId!;
        await waitUntil(async () => {
          const task = await rpc(actor, 'bureau.tasks.get', { taskId: run });
          return /"(completed|failed)"/u.test(task);
        });
        await rpc(actor, 'bureau.tasks.explain', { runId: run });
        await rpc(actor, 'bureau.runs.timeline', { runId: run });
        await rpc(actor, 'bureau.sessions.get', { sessionId: session });
      }
      expect(workspace.responses()).toBe(1);

      for (const actor of ['admin', 'bob', 'other-admin']) {
        for (const method of [
          'bureau.tasks.list',
          'bureau.sessions.list',
          'bureau.audit.query',
          'bureau.events',
          'bureau.agents.catalog',
          'bureau.diagnostics.get',
          'bureau.health.attention',
          'interborough.connections.list',
        ])
          await rpc(actor, method);
        // The holder's own status is where their email belongs.
        const paths = ['/host/providers', '/host/status'];
        if (actor !== 'admin') paths.push('/host/chatgpt');
        for (const path of paths) {
          const reply = await workspace.call(actor, 'GET', path);
          answers.push(reply.text);
        }
      }
      const listed = await workspace.operation('admin', 'list');
      const plan = (listed.result as { connections: { id: string }[] }).connections[0]!.id;
      for (const name of ['get', 'grants.list', 'disconnect']) {
        const outcome = await workspace.operation('admin', name, { connectionId: plan });
        answers.push(outcome.text);
      }
      const status = await workspace.call('admin', 'GET', '/host/chatgpt');
      answers.push(status.text);
    });

    const tokens = workspace.issuer.issuedTokens;
    const codes = workspace.issuer.requests
      .map((request) => request.form.get('code_verifier'))
      .filter((value) => value !== null);
    const canaries = [
      ...tokens,
      ...codes,
      'issued-client-1',
      'subject-issued-client-1',
      'subject-issued-client-1@example.test',
    ];
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    expect(codes.length).toBe(1);

    // The one match there is, and it is the sealed store's own format (COR-3225): a record names its
    // connection outside what it seals, and an account's connection is named for its client.
    const binding = '"connectionId":"account-issued-client-1"';
    const stored = await filesUnder(workspace.home);
    expect(stored.filter(([, text]) => text.includes(binding)).length).toBeGreaterThan(0);
    const searched = [
      ['an answer', answers.join('\n')] as const,
      ['the host log', workspace.logged.join('\n')] as const,
      ['the console', printed] as const,
      ...stored.map(([path, text]) => [path, text.replaceAll(binding, '')] as const),
    ];
    const found = canaries.flatMap((canary) =>
      searched
        .filter(([, text]) => text.includes(canary))
        .map(([where]) => `${canary.slice(0, 20)} in ${where.replace(workspace.home, 'home')}`),
    );
    expect(found).toEqual([]);
    // Nothing was searched in vain: each sink held something.
    expect(answers.length).toBeGreaterThan(30);
    expect(workspace.logged.length).toBeGreaterThan(0);
    expect(printed.length).toBeGreaterThan(0);
  });
});
