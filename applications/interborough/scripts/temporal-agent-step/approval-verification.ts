import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

import { encodeStorageKeyComponent, textValueStore } from '@lostgradient/storage';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { spawnPipedWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import { closingDevelopmentServer, developmentServerReady } from './diagnostics';
import {
  approvalDefinition,
  approvalWorkflowName,
  type ProviderReceipt,
} from './example/approval-contract';
import { databaseUrl } from './example/environment-configuration';
import type { runApprovedAgent } from './example/workflow';

export interface Run {
  readonly workflowId: string;
  readonly runId: string;
  readonly operationId: string;
}

export interface OpenApproval {
  readonly approvalId: string;
  readonly revision: number;
  readonly actionDigest: string;
  readonly expiresAt: number;
  readonly status: string;
  readonly action: { readonly summary?: string };
}

/** What `decide.js` prints: the operation envelope. */
export interface Envelope {
  readonly ok: boolean;
  readonly data?: { readonly updateId: string; readonly receipt: Record<string, unknown> };
  readonly error?: { readonly code: string; readonly details?: { readonly failureType?: string } };
}

interface Hold {
  /** Resolves when the request reaches the provider. */
  readonly arrived: Promise<void>;
  release(): void;
}

/** A loopback provider the test owns. It records one effect per operation ID. */
async function startProvider() {
  const effects = new Map<string, ProviderReceipt>();
  const dispatches: string[] = [];
  const unrecorded = new Set<string>();
  const failing = new Set<string>();
  const outages = new Set<string>();
  const holds = new Map<string, { arrive(): void; released: Promise<void> }>();

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const operationId = decodeURIComponent(request.url!.slice('/operations/'.length));
    const body = await text(request);
    // An outage starts with the dispatch: from then on nothing about the operation can be asked.
    if (
      outages.has(operationId) &&
      (request.method === 'POST' || dispatches.includes(operationId))
    ) {
      if (request.method === 'POST') dispatches.push(operationId);
      response.writeHead(503).end();
      return;
    }
    if (request.method === 'POST') {
      dispatches.push(operationId);
      if (failing.has(operationId)) {
        response.writeHead(500).end();
        return;
      }
      if (!unrecorded.has(operationId) && !effects.has(operationId)) {
        const parameters = JSON.parse(body) as { arguments: { value: string } };
        effects.set(operationId, {
          operationId,
          receiptId: `receipt/${operationId}`,
          result: `stored:${parameters.arguments.value}`,
        });
      }
    }
    const hold = holds.get(`${request.method} ${operationId}`);
    if (hold !== undefined) {
      hold.arrive();
      await hold.released;
    }
    const receipt = effects.get(operationId);
    if (receipt === undefined) response.writeHead(404).end();
    else {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(receipt));
    }
  }

  const server = createServer((request, response) => {
    void answer(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address !== null && typeof address !== 'string');
  return {
    url: `http://127.0.0.1:${address.port}`,
    effects,
    dispatches,
    unrecorded,
    failing,
    outages,
    dispatchCount: (operationId: string) => dispatches.filter((id) => id === operationId).length,
    hold(method: 'GET' | 'POST', operationId: string): Hold {
      const arrived = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      holds.set(`${method} ${operationId}`, {
        arrive: arrived.resolve,
        released: released.promise,
      });
      return { arrived: arrived.promise, release: () => released.resolve() };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Run one scenario against the installed example, its own server, provider and budget scope. */
export async function verifyApproval(
  name: string,
  scenario: (harness: Awaited<ReturnType<typeof createHarness>>) => Promise<void>,
): Promise<void> {
  const [directory] = process.argv.slice(2);
  const url = databaseUrl();
  assert(directory !== undefined && url !== undefined);
  Runtime.install({ logger: new DefaultLogger('ERROR') });
  const environment = await TestWorkflowEnvironment.createLocal();
  process.stderr.write(developmentServerReady);
  try {
    const harness = await createHarness(environment, directory, url, name);
    try {
      await scenario(harness);
      await harness.replay();
    } finally {
      await harness.close();
    }
  } finally {
    process.stderr.write(closingDevelopmentServer);
    await environment.teardown();
  }
}

async function createHarness(
  environment: TestWorkflowEnvironment,
  directory: string,
  connectionString: string,
  name: string,
) {
  const namespace = environment.namespace ?? 'default';
  const taskQueue = `corvidae-approval-${name}`;
  const budgetScope = `${name}-${randomUUID()}`;
  const provider = await startProvider();
  const storage = new PostgresStorage({ url: connectionString });
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  const prefix =
    'operative:mediated-budget:v1:' +
    ['corvidae-agent-example', budgetScope].map(encodeStorageKeyComponent).join(':');
  const runs: Run[] = [];
  const workers: ReturnType<typeof startWorker>[] = [];
  const { workflow } = environment.client;
  const handle = ({ workflowId, runId }: Run) =>
    workflow.getHandle<typeof runApprovedAgent>(workflowId, runId, { followRuns: false });

  function startWorker() {
    const child = spawnPipedWithHangGuard([
      process.execPath,
      '--trace-deprecation',
      join(directory, 'dist', 'approval-worker.js'),
      environment.address,
      namespace,
      taskQueue,
      provider.url,
      budgetScope,
    ]);
    const output = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { child, output };
  }

  /**
   * Whether the Workflow has handled the digest for `revision`, and so published it. A Query sent
   * before a Worker is polling would wait out its startup, so this reads History.
   */
  async function published(run: Run, revision: number): Promise<boolean> {
    const history = await handle(run).fetchHistory();
    const events = history.events ?? [];
    assertNoTaskFailure(run, events);
    const described = new Set(
      events
        .filter(
          (event) =>
            event.activityTaskScheduledEventAttributes?.activityType?.name === 'describeApproval',
        )
        .map((event) => String(event.eventId)),
    );
    let digests = 0;
    for (const event of events) {
      const completed = event.activityTaskCompletedEventAttributes?.scheduledEventId;
      if (described.has(String(completed))) digests++;
      else if (digests >= revision && event.workflowTaskCompletedEventAttributes) return true;
    }
    return false;
  }

  /** A Workflow Task that fails is retried forever, so waiting on such a Run would never end. */
  function assertNoTaskFailure(
    run: Run,
    events: readonly { workflowTaskFailedEventAttributes?: unknown }[],
  ) {
    const failed = events.find((event) => event.workflowTaskFailedEventAttributes);
    assert.equal(failed, undefined, `a Workflow Task of ${run.workflowId} failed`);
  }

  /** The History event of the named Activity being scheduled or started. */
  async function activityEvents(run: Run, activityName: string) {
    const history = await handle(run).fetchHistory();
    const scheduled = history.events?.find(
      (event) => event.activityTaskScheduledEventAttributes?.activityType?.name === activityName,
    );
    const started = history.events?.find(
      (event) =>
        scheduled !== undefined &&
        String(event.activityTaskStartedEventAttributes?.scheduledEventId) ===
          String(scheduled.eventId),
    );
    return { scheduled, started };
  }

  /**
   * The named Activity while it is still open. History cannot say whether an attempt is running: the
   * server writes the start of an Activity with a retry policy only when the Activity closes.
   */
  async function pendingActivity(run: Run, activityName: string) {
    const { raw } = await handle(run).describe();
    return raw.pendingActivities?.find((pending) => pending.activityType?.name === activityName);
  }

  return {
    provider,
    handle,
    activityEvents,
    pendingActivity,
    /** Wait for the Run to close, failing at once if it can only retry a Workflow Task. */
    async closed(run: Run): Promise<void> {
      await waitUntil(
        async () => {
          const history = await handle(run).fetchHistory();
          assertNoTaskFailure(run, history.events ?? []);
          const description = await handle(run).describe();
          return description.status.name !== 'RUNNING';
        },
        { message: `the end of ${run.workflowId}` },
      );
    },
    /** A Worker on the same task queue that runs Workflow code and polls for no Activity. */
    async workflowOnlyWorker(): Promise<Worker> {
      return Worker.create({
        connection: environment.nativeConnection,
        namespace,
        taskQueue,
        workflowsPath: await realpath(join(directory, 'workflow.ts')),
      });
    },
    /** Forget the sticky queue of a Worker that was killed, so no Query waits on it. */
    async resetStickyQueue({ workflowId, runId }: Run) {
      await environment.client.workflowService.resetStickyTaskQueue({
        namespace,
        execution: { workflowId, runId },
      });
    },
    startWorker() {
      const worker = startWorker();
      workers.push(worker);
      return worker;
    },
    async start(label: string, approvalLifetimeMilliseconds?: number): Promise<Run> {
      const workflowId = `${name}-${label}`;
      const started = await workflow.start<typeof runApprovedAgent>(approvalWorkflowName, {
        workflowId,
        taskQueue,
        args: [
          {
            sessionId: label,
            definition: approvalDefinition,
            prompt: 'Remember the example value.',
            ...(approvalLifetimeMilliseconds === undefined ? {} : { approvalLifetimeMilliseconds }),
          },
        ],
      });
      const runId = started.firstExecutionRunId;
      const run = { workflowId, runId, operationId: `operation/${runId}` };
      runs.push(run);
      return run;
    },
    /** The open request at `revision`, once the Workflow has published it. */
    async openApproval(run: Run, revision = 1): Promise<OpenApproval> {
      await waitUntil(() => published(run, revision), {
        message: `approval revision ${revision} of ${run.workflowId}`,
      });
      const state = await handle(run).query<OpenApproval>('sempiternal.approval.state');
      assert.equal(state.revision, revision);
      return state;
    },
    /** Run the installed `decide.js`, as a reviewer would. */
    async decide(run: Run, command?: Record<string, unknown>, principal = 'alice') {
      const child = spawnPipedWithHangGuard([
        process.execPath,
        '--trace-deprecation',
        join(directory, 'dist', 'decide.js'),
        environment.address,
        namespace,
        run.workflowId,
        run.runId,
        principal,
        ...(command === undefined ? [] : [JSON.stringify(command)]),
      ]);
      const [output, diagnostics] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      await child.exited;
      assert.equal(diagnostics, '');
      return JSON.parse(output) as Envelope;
    },
    async allocated(): Promise<string> {
      const stored = await store.get(`${prefix}:balance`);
      return stored === null ? '0' : (JSON.parse(stored) as { allocated: string }).allocated;
    },
    /** The reservation's committed states, or `undefined` when none was ever made. */
    async reservation(run: Run): Promise<string[] | undefined> {
      const stored = await store.get(
        `${prefix}:request:${encodeStorageKeyComponent(run.operationId)}`,
      );
      if (stored === null) return undefined;
      const row = JSON.parse(stored) as { receipts: { receipt: { state: string } }[] };
      return row.receipts.map((entry) => entry.receipt.state);
    },
    async replay() {
      // Bundled once: given a path, every replay would bundle the Workflow code again.
      const workflowBundle = await bundleWorkflowCode({
        workflowsPath: await realpath(join(directory, 'workflow.ts')),
        logger: new DefaultLogger('ERROR'),
      });
      for (const run of runs) {
        const history = await handle(run).fetchHistory();
        await Worker.runReplayHistory({ workflowBundle }, history, run.workflowId);
      }
    },
    async close() {
      for (const { child, output } of workers) {
        child.kill('SIGINT');
        await child.exited;
        const [, diagnostics] = await output;
        process.stderr.write(diagnostics);
      }
      await provider.close();
      await storage[Symbol.asyncDispose]();
    },
  };
}
