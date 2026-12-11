import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openBungalow } from '@lostgradient/bungalow';
import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';
import { createAgent, createDefaultRuntimeServices } from '@lostgradient/operative';
import { expect, test } from 'bun:test';

import { APPLICATION_NAME, startHost, type Host } from './host.ts';
import { createHostStorage, disposeHostStorage } from './locations.ts';

type InputCapture = {
  readonly records: ReadonlyArray<readonly [string, string]>;
  readonly marker: {
    readonly captureTime: number;
    readonly deploymentId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly sessionId: string;
  };
};

test('opens captured pre-extraction storage and preserves accepted inputs through the Weft driver', async () => {
  const capture = (await Bun.file(
    new URL('./fixtures/pre-extraction-weft-input.json', import.meta.url),
  ).json()) as InputCapture;
  const home = await mkdtemp(join(tmpdir(), 'interborough-weft-upgrade-'));
  // The captured writer's leases have expired and both input command deadlines are still active.
  const now = capture.marker.captureTime + 5 * 60 * 1000;
  const principal = 'anonymous:local';
  let resumedSteps = 0;
  const hostOptions = {
    environment: { INTERBOROUGH_HOME: home },
    buildDirectory: home,
    port: 0,
    directoryWatch: false,
    plugins: [],
    log() {},
    runtime: {
      ...createDefaultRuntimeServices(),
      clock: { now: () => now, nowISO: () => new Date(now).toISOString() },
    },
    extraAgents: {
      agents: {
        default: createAgent({
          generate: async ({ conversation }) => {
            resumedSteps++;
            return {
              content: conversation
                .getMessages()
                .flatMap(({ role, content }) =>
                  role === 'user' && typeof content === 'string' ? [content] : [],
                )
                .join(' / '),
              toolCalls: [],
            };
          },
        }),
      },
    },
  } as const;
  const { runId, sessionId, workspaceId: scope } = capture.marker;
  const reference = {
    version: 1,
    run: { kind: 'agent-run', scope, id: runId },
    session: { kind: 'session', scope, id: sessionId },
  } as const;

  async function verifyResult(host: Host) {
    expect(host.workspaceId).toBe(scope);
    const client = createBureauClientWithFetch({ baseUrl: new URL('/bureau', host.url).href });
    expect(await client['bureau.contexts.get']({ contextId: sessionId })).toMatchObject({
      id: sessionId,
      owner: principal,
    });
    const result = await host.bureau.execution.result(reference, principal);
    if (result.status !== 'completed') {
      const detail = result.status === 'ended' ? result.detail : undefined;
      throw new Error(`Expected the saved run to complete. Got ${result.status}. ${detail ?? ''}`);
    }
    expect(result.result.content).toBe('Start / first / second');
    expect(await host.bureau.execution.result(reference, 'another-owner')).toEqual({
      status: 'not-found',
    });
    for (const id of ['input-a', 'input-b']) {
      expect(await host.bureau.execution.inputReceipt(reference, principal, id)).toMatchObject({
        status: 'recorded',
        receipt: { id, sessionId, state: 'promoted' },
      });
    }
  }

  try {
    await writeFile(join(home, 'deployment-id'), capture.marker.deploymentId + '\n');
    const bungalow = await openBungalow({
      name: APPLICATION_NAME,
      environment: hostOptions.environment,
    });
    try {
      const storage = createHostStorage(bungalow.database);
      try {
        for (const [key, value] of capture.records)
          await storage.put(key, Buffer.from(value, 'base64'));
      } finally {
        await disposeHostStorage(storage);
      }
    } finally {
      bungalow.close();
    }

    const first = await startHost(hostOptions);
    try {
      await first.bureau.recovery();
      await first.bureau.tasks.wait(runId);
      await verifyResult(first);
    } finally {
      await first.close();
    }
    const reopened = await startHost(hostOptions);
    try {
      expect(reopened.runtimeInstanceId).not.toBe(first.runtimeInstanceId);
      await verifyResult(reopened);
      expect(resumedSteps).toBe(1);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
