import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  createAssetService,
  createBureau,
  createMemoryAssetStorage,
  type AgentExecutionDriver,
  type AgentExecutionReference,
  type AssetService,
  type Bureau,
} from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import {
  createAgent,
  RunAbortedEvent,
  RunCompletedEvent,
  RunErrorEvent,
  stopWhen,
  type GuardrailsOptions,
} from '@lostgradient/operative';
import { createScriptedGenerate, createScriptedTool } from '@lostgradient/operative/testing';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { Client } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createToolbox } from 'armorer';

import { agentScenarioFixtures, matchesAgentScenario } from './agent-scenarios';

const scope = agentScenarioFixtures.cancellation.input.pending.scope;
const principal = 'fixture-owner';
const mailboxText = 'Consume the admitted note once.';

/** The tool-call guardrail both engines apply to the guarded agent: it refuses every call. */
const guardedGuardrails: GuardrailsOptions = {
  tools: {
    validators: [
      {
        name: 'refuse-guarded-effect',
        action: 'block',
        validate: async () => ({ valid: false, category: 'fixture', confidence: 1 }),
      },
    ],
  },
};

function scriptedAgents() {
  const tool = createScriptedTool('record_boundary', [{ kind: 'resolve', result: 'recorded' }]);
  const guardedTool = createScriptedTool('guarded_effect', [{ kind: 'resolve', result: 'ran' }]);
  return {
    tool,
    toolbox: createToolbox([tool]),
    guardedTool,
    guardedToolbox: createToolbox([guardedTool]),
    guarded: createScriptedGenerate([
      {
        kind: 'respond',
        response: { content: '', toolCalls: [{ name: guardedTool.name, arguments: {} }] },
      },
      { kind: 'respond', response: { content: 'The guardrail refused the call.', toolCalls: [] } },
    ]),
    mailbox: createScriptedGenerate([
      { kind: 'block', barrier: 'admit-input' },
      {
        kind: 'respond',
        response: { content: '', toolCalls: [{ name: tool.name, arguments: {} }] },
      },
      { kind: 'respond', response: { content: mailboxText, toolCalls: [] } },
    ]),
    pending: createScriptedGenerate([
      { kind: 'block', barrier: 'cancel-provider' },
      { kind: 'respond', response: { content: 'late provider result', toolCalls: [] } },
    ]),
    completed: createScriptedGenerate([
      {
        kind: 'respond',
        response: {
          content: agentScenarioFixtures.cancellation.input.committedResult,
          toolCalls: [],
        },
      },
    ]),
    // Publishes the fixture's bytes through Bureau's asset tool, then a publication it refuses.
    artifact: createScriptedGenerate([
      {
        kind: 'respond',
        response: {
          content: '',
          toolCalls: [
            {
              name: 'bureau__assets-publish',
              arguments: { text: artifact.content, mediaType: artifact.mediaType },
            },
            {
              name: 'bureau__assets-publish',
              arguments: { base64: 'not base64!', mediaType: artifact.mediaType },
            },
          ],
        },
      },
      { kind: 'respond', response: { content: 'Published.', toolCalls: [] } },
    ]),
  };
}

const artifact = agentScenarioFixtures['generated-artifact'].input;

/**
 * The generated-artifact fixture as an engine observes it (COR-3190): the reference the tool
 * returned and the one the owner resolves through `bureau.assets`, named by the fixture's ID, with
 * what the resolved bytes are, and the reference a refused publication left.
 */
async function sameArtifact(driver: AgentExecutionDriver, assets: AssetService | undefined) {
  const reference = await start(driver, 'artifact', artifact.run.id, 'Publish the artifact.');
  const reading = await terminal(driver, reference);
  assert.equal(reading.status, 'completed');
  const [published, refused] = reading.result.steps.flatMap((step) => step.results);
  const assetIdOf = (result: typeof published) => {
    const answer = result?.outcome === 'success' ? result.result : undefined;
    return typeof answer === 'object' && answer !== null && 'assetId' in answer
      ? String(answer.assetId)
      : null;
  };
  const assetId = assetIdOf(published);
  assert(assetId !== null && assets !== undefined);
  const resolved = await assets.resolve({ assetId }, { id: principal });
  assert(resolved.content.kind === 'bytes');
  const named = (id: string | null) => (id === assetId ? artifact.artifactId : id);
  return {
    run: artifact.run,
    returnedReference: { scope, id: named(assetId) },
    resolvedReference: { scope, id: named(resolved.descriptor.assetId) },
    resolvedMediaType: resolved.descriptor.mediaType,
    resolvedByteLength: resolved.content.bytes.byteLength,
    resolvedSha256: createHash('sha256').update(resolved.content.bytes).digest('hex'),
    referenceAfterRejectedPublication: named(assetIdOf(refused)),
  };
}

type Agents = ReturnType<typeof scriptedAgents>;
type CountTerminal = (reference: AgentExecutionReference) => Promise<number>;

async function start(
  driver: AgentExecutionDriver,
  agentName: string,
  commandId: string,
  input: string,
) {
  const request = { agentName, input, commandId, principal };
  const started = await driver.start(request);
  assert.equal(started.status, 'admitted');
  assert.equal(started.reference.run.scope, scope);
  assert.equal(started.reference.session.scope, scope);
  assert.equal(started.receipt?.runId, started.reference.run.id);
  const retried = await driver.start(request);
  assert.deepEqual(retried, started);
  return started.reference;
}

async function terminal(driver: AgentExecutionDriver, reference: AgentExecutionReference) {
  let reading: Awaited<ReturnType<AgentExecutionDriver['result']>> | undefined;
  await waitUntil(
    async () => {
      reading = await driver.result(reference, principal);
      return reading.status !== 'not-terminal';
    },
    { message: 'the owned run to settle' },
  );
  assert(reading?.status === 'completed' || reading?.status === 'ended');
  return reading;
}

async function sameMailbox(driver: AgentExecutionDriver, agents: Agents) {
  assert.equal(driver.capabilities.start, 'supported');
  assert.equal(driver.capabilities.input, 'supported');
  assert.equal(driver.capabilities.result, 'supported');
  const reference = await start(driver, 'mailbox', 'mailbox-start', 'Start with an empty mailbox.');
  await agents.mailbox.reached('admit-input');
  const input = { id: 'note', principal, payload: mailboxText, deliveryMode: 'queue' } as const;
  assert.deepEqual(await driver.input(reference, { ...input, principal: 'other-owner' }), {
    status: 'not-found',
  });

  try {
    const first = await driver.input(reference, input);
    assert(first.status === 'recorded' && first.admission.outcome === 'admitted');
    const retry = await driver.input(reference, input);
    assert(retry.status === 'recorded' && retry.admission.outcome === 'replayed');
    assert.deepEqual(retry.admission.receipt, first.admission.receipt);
    assert.equal(first.admission.receipt.sessionId, reference.session.id);
    assert.equal(first.admission.receipt.state, 'queued');
    const changed = await driver.input(reference, { ...input, payload: 'changed' });
    assert(changed.status === 'recorded' && changed.admission.outcome === 'conflict');
    assert.equal(changed.admission.conflict.reason, 'payload-mismatch');
  } finally {
    agents.mailbox.release('admit-input');
  }

  await readDeliveredMailbox(driver, reference);
  assert.equal(agents.tool.callCount, 1);
  return reference;
}

async function readDeliveredMailbox(
  driver: AgentExecutionDriver,
  reference: AgentExecutionReference,
) {
  const reading = await terminal(driver, reference);
  assert.equal(reading.status, 'completed');
  const receipt = await driver.inputReceipt(reference, principal, 'note');
  assert.equal(receipt.status, 'recorded');
  assert.equal(receipt.receipt.sessionId, reference.session.id);
  assert.equal(receipt.receipt.state, 'promoted');
  const notes = reading.result.conversation
    .getMessages()
    .filter((message) => message.role === 'user' && message.content === mailboxText);
  assert.equal(notes.length, 1);
  assert.equal(reading.result.content, mailboxText);
  assert.equal(reading.result.steps.length, 2);
}

async function sameCancellation(
  driver: AgentExecutionDriver,
  agents: Agents,
  countTerminal: CountTerminal,
) {
  const fixture = agentScenarioFixtures.cancellation.input;
  assert.equal(driver.capabilities.cancel, 'supported');
  const pending = await start(
    driver,
    'pending',
    fixture.pending.id,
    'Hold the pending provider call.',
  );
  await agents.pending.reached('cancel-provider');
  try {
    assert.deepEqual(await driver.cancel(pending, 'other-owner'), { status: 'not-found' });
    const canceled = await driver.cancel(pending, principal);
    assert.equal(canceled.status, 'recorded');
    const signal = agents.pending.calls[0]?.context.signal;
    assert(signal);
    await waitUntil(() => signal.aborted, {
      message: 'the blocked provider to receive cancellation',
    });
  } finally {
    agents.pending.release('cancel-provider');
  }
  const ended = await terminal(driver, pending);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.workflowStatus, 'cancelled');

  const previouslyCompleted = await start(
    driver,
    'completed',
    fixture.completed.id,
    'Commit a result.',
  );
  const committed = await terminal(driver, previouslyCompleted);
  assert.equal(committed.status, 'completed');
  const refused = await driver.cancel(previouslyCompleted, principal);
  assert.deepEqual(refused, {
    status: 'recorded',
    receipt: { receipt: 'rejected', reason: 'already-terminal' },
  });
  const unaltered = await terminal(driver, previouslyCompleted);
  assert.equal(unaltered.status, 'completed');
  assert.equal(unaltered.result.content, committed.result.content);
  assert.notEqual(pending.run.id, previouslyCompleted.run.id);
  assert.equal(agents.pending.callCount, 1);
  assert.equal(agents.completed.callCount, 1);
  assert.equal(
    matchesAgentScenario('cancellation', {
      // The fixture IDs are command IDs. The provider's opaque Run IDs above are
      // used for all operations and for the individual history counts.
      pendingCase: {
        run: fixture.pending,
        outcome: ended.workflowStatus === 'cancelled' ? 'canceled' : ended.workflowStatus,
        terminalEvents: await countTerminal(pending),
      },
      terminalCase: {
        run: fixture.completed,
        outcome: unaltered.status,
        result: unaltered.result.content,
        terminalEvents: await countTerminal(previouslyCompleted),
      },
    }),
    true,
  );
}

/** What a refused tool call leaves on an engine: each result's tool, outcome and code, and the tool's call count. */
async function sameGuardrail(driver: AgentExecutionDriver, agents: Agents) {
  const reference = await start(driver, 'guarded', 'guarded-start', 'Call the guarded tool.');
  const reading = await terminal(driver, reference);
  assert.equal(reading.status, 'completed');
  return {
    results: reading.result.steps.flatMap((step) =>
      step.results.map(({ toolName, outcome, error }) => ({
        toolName,
        outcome,
        code: error?.code,
      })),
    ),
    calls: agents.guardedTool.callCount,
  };
}

function weftCounter(feeds: Bureau['internals']['runEventFeeds']): CountTerminal {
  const outcomes = new Set<string>([
    RunAbortedEvent.type,
    RunCompletedEvent.type,
    RunErrorEvent.type,
  ]);
  return async (reference) => {
    const entry = feeds.get(reference.run.id);
    assert(entry);
    let count = 0;
    await waitUntil(
      async () => {
        count = 0;
        for await (const event of entry.feed.replay()) {
          assert.equal(event.runId, reference.run.id);
          if (outcomes.has(event.kind)) count += 1;
        }
        return count > 0;
      },
      { message: 'the Weft run event feed to record its terminal event' },
    );
    return count;
  };
}

function temporalCounter(client: Client): CountTerminal {
  return async ({ run }) => {
    const [workflowId, runId] = run.id.split('@');
    assert(workflowId && runId);
    const handle = client.workflow.getHandle(workflowId, runId, { followRuns: false });
    const description = await handle.describe();
    assert.equal(description.runId, runId);
    const history = await handle.fetchHistory();
    return (
      history.events?.filter((event) =>
        Boolean(
          event.workflowExecutionCanceledEventAttributes ??
          event.workflowExecutionCompletedEventAttributes ??
          event.workflowExecutionFailedEventAttributes,
        ),
      ).length ?? 0
    );
  };
}

const ordinary = scriptedAgents();
const storage = new MemoryStorage();
const weftAssetStorage = createMemoryAssetStorage();
const openWeft = () =>
  createBureau({
    id: scope,
    storage,
    durable: true,
    assets: { storage: weftAssetStorage },
    // An agent holds Bureau's asset tool as the built-in plugin contributes it.
    agentsWithBureauTools: {
      artifact: (tools) =>
        createAgent({
          generate: ordinary.artifact,
          toolbox: createToolbox(Object.values(tools)),
          stopWhen: stopWhen.noToolCalls(),
        }),
    },
    agents: {
      mailbox: createAgent({
        generate: ordinary.mailbox,
        toolbox: ordinary.toolbox,
        stopWhen: stopWhen.noToolCalls(),
      }),
      pending: createAgent({ generate: ordinary.pending }),
      completed: createAgent({ generate: ordinary.completed }),
      guarded: createAgent({
        generate: ordinary.guarded,
        toolbox: ordinary.guardedToolbox,
        stopWhen: stopWhen.noToolCalls(),
        guardrails: guardedGuardrails,
      }),
    },
  });
let weftGuardrail: Awaited<ReturnType<typeof sameGuardrail>> | undefined;
let weftArtifact: Awaited<ReturnType<typeof sameArtifact>> | undefined;
try {
  const first = await openWeft();
  let reference: AgentExecutionReference;
  try {
    reference = await sameMailbox(first.execution, ordinary);
  } finally {
    await first.dispose();
  }
  const reopened = await openWeft();
  try {
    await readDeliveredMailbox(reopened.execution, reference);
    assert.equal(ordinary.tool.callCount, 1);
    await sameCancellation(
      reopened.execution,
      ordinary,
      weftCounter(reopened.internals.runEventFeeds),
    );
    weftGuardrail = await sameGuardrail(reopened.execution, ordinary);
    weftArtifact = await sameArtifact(reopened.execution, reopened.assets);
  } finally {
    await reopened.dispose();
  }
} finally {
  storage[Symbol.dispose]();
}

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-evaluation-engines';
const native = scriptedAgents();
const definition = { revision: 'engine-fixture-v1', maximumSteps: 2 } as const;
function generation(agentName: string) {
  if (agentName === 'mailbox') return native.mailbox;
  if (agentName === 'pending') return native.pending;
  if (agentName === 'completed') return native.completed;
  if (agentName === 'guarded') return native.guarded;
  if (agentName === 'artifact') return native.artifact;
  return undefined;
}
let temporalGuardrail: Awaited<ReturnType<typeof sameGuardrail>> | undefined;
let temporalArtifact: Awaited<ReturnType<typeof sameArtifact>> | undefined;
// The Worker's host supplies the asset service, over storage its own `bureau.assets` reads.
const temporalAssetStorage = createMemoryAssetStorage();
const workerAssets = await createAssetService({ storage: temporalAssetStorage });

try {
  const worker = await Worker.create({
    workflowsPath,
    taskQueue,
    connection: environment.nativeConnection,
    activities: createTemporalSessionActivities({
      assets: workerAssets,
      resolveAgent(request) {
        const generate = generation(request.agentName);
        if (
          request.scope !== scope ||
          request.principal !== principal ||
          request.revision !== definition.revision ||
          generate === undefined
        )
          return undefined;
        if (request.agentName === 'guarded') {
          return { generate, toolbox: native.guardedToolbox, guardrails: guardedGuardrails };
        }
        if (request.agentName === 'artifact') return { generate };
        return { generate, toolbox: native.toolbox };
      },
    }),
  });
  const openTemporal = () =>
    createBureau({
      id: scope,
      assets: { storage: temporalAssetStorage },
      execution: createTemporalBureauExecution({
        client: environment.client,
        taskQueue,
        resolveAgent: (name) => (generation(name) === undefined ? undefined : definition),
      }),
    });
  await worker.runUntil(async () => {
    const first = await openTemporal();
    let reference: AgentExecutionReference;
    try {
      reference = await sameMailbox(first.execution, native);
    } finally {
      await first.dispose();
    }
    const reopened = await openTemporal();
    try {
      await readDeliveredMailbox(reopened.execution, reference);
      assert.equal(native.tool.callCount, 1);
      await sameCancellation(reopened.execution, native, temporalCounter(environment.client));
      temporalGuardrail = await sameGuardrail(reopened.execution, native);
      temporalArtifact = await sameArtifact(reopened.execution, reopened.assets);
    } finally {
      await reopened.dispose();
    }
  });
} finally {
  await workerAssets.shutdown();
  await environment.teardown();
}

// The same tool publication reads back the same bytes on both engines, and a refused one leaves
// no reference.
assert.deepEqual(temporalArtifact, weftArtifact);
assert.equal(
  matchesAgentScenario('generated-artifact', weftArtifact),
  true,
  JSON.stringify(weftArtifact),
);

// The same agent and guardrail refuse the same call on both engines, and the tool never runs.
assert.deepEqual(temporalGuardrail, weftGuardrail);
assert.deepEqual(weftGuardrail, {
  results: [{ toolName: 'guarded_effect', outcome: 'error', code: 'GUARDRAIL_BLOCKED' }],
  calls: 0,
});

process.stdout.write('Matched owned mailbox and cancellation scenarios on Weft and Temporal.\n');
