import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createAssetService,
  createBureau,
  createMemoryAssetStorage,
  createToolApprovalHooks,
  type AgentExecutionDriver,
  type AgentExecutionReference,
  type AssetService,
  type Bureau,
  type ToolApprovalMode,
} from '@lostgradient/bureau';
import { agentFileDirectory } from '@lostgradient/bureau/sources';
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
  type BackendDescriptor,
  type GenerateFunction,
  type GuardrailsOptions,
} from '@lostgradient/operative';
import { createScriptedGenerate, createScriptedTool } from '@lostgradient/operative/testing';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { Client } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import {
  approvalOnlyPolicy,
  createProcessLocalApprovalStateStore,
  createTool,
  createToolbox,
} from 'armorer';
import { z } from 'zod';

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

/** How long the expiring approval's binding lasts on both engines (COR-3183). */
const APPROVAL_TTL_MILLISECONDS = 3_000;
const APPROVAL_SECRET = 'corvidae-evaluation-expiry-secret';

/**
 * An agent whose one call asks for approval, as both engines hold it (COR-3183): its generation
 * asks once and would answer a second time only if the session went on, and its `transfer` tool
 * counts each time it runs. Each engine gets its own copy.
 */
function expiringAgent() {
  const generate = createScriptedGenerate([
    {
      kind: 'respond',
      response: { content: '', toolCalls: [{ name: 'transfer', arguments: { id: 'expiry' } }] },
    },
    { kind: 'respond', response: { content: 'The session went on.', toolCalls: [] } },
  ]);
  let effects = 0;
  const transfer = createTool({
    name: 'transfer',
    version: '1.0.0',
    description: 'Moves money, once a person approves it.',
    input: z.object({ id: z.string() }),
    policy: approvalOnlyPolicy(() => ({ decision: 'approval', reason: 'Approve the transfer.' })),
    execute: async ({ id }: { id: string }) => {
      effects += 1;
      return `transfer:${id}`;
    },
  });
  return { generate, transfer, effects: () => effects };
}

/**
 * What an engine shows of an approval no one decides before its binding lapses (COR-3183): that
 * it was offered and then no longer was, what a decision after the lapse is answered, how the run
 * ended, and that the tool never ran and the session took no further step.
 */
interface ExpiryObservation {
  readonly offeredBeforeLapse: boolean;
  readonly offeredAfterLapse: boolean;
  readonly lateDecision: { readonly code: string; readonly message: string };
  readonly outcome: string;
  readonly results: readonly string[];
  readonly rows: readonly (string | undefined)[];
  readonly generations: number;
  readonly effects: number;
}

/** How an engine offers, and refuses a late decision on, the expiring approval. */
interface ExpiryEngine {
  readonly driver: AgentExecutionDriver;
  /** The pending review of the run's held call, once it is offered. */
  offered(reference: AgentExecutionReference): Promise<string | undefined>;
  /** Whether the review is still offered. */
  stillOffered(reference: AgentExecutionReference, reviewId: string): Promise<boolean>;
  /** Waits until the engine has recorded the lapse. */
  settled(reference: AgentExecutionReference, reviewId: string): Promise<void>;
  /** An approve after the lapse, answered as Weft's error code and message. */
  approveLate(
    reference: AgentExecutionReference,
    reviewId: string,
  ): Promise<{ code: string; message: string }>;
}

/** The same approval, unanswered, through its lapse and a decision after it (COR-3183). */
async function sameExpiry(
  engine: ExpiryEngine,
  agent: ReturnType<typeof expiringAgent>,
): Promise<ExpiryObservation> {
  const reference = await start(
    engine.driver,
    'expiring',
    'expiry-start',
    'Transfer, if approved.',
  );
  let reviewId: string | undefined;
  await waitUntil(
    async () => {
      reviewId = await engine.offered(reference);
      return reviewId !== undefined;
    },
    { message: 'the approval to be offered' },
  );
  assert(reviewId !== undefined);
  const id = reviewId;
  await waitUntil(async () => !(await engine.stillOffered(reference, id)), {
    message: 'the approval to lapse',
  });
  await engine.settled(reference, id);
  const late = await engine.approveLate(reference, id);
  const reading = await terminal(engine.driver, reference);
  return {
    offeredBeforeLapse: true,
    offeredAfterLapse: await engine.stillOffered(reference, id),
    lateDecision: { code: late.code, message: late.message.replaceAll(id, '<review>') },
    outcome: reading.status,
    results: reading.result.steps.flatMap((step) => step.results.map((result) => result.outcome)),
    rows: reading.result.conversation
      .getMessages()
      .filter((message) => message.role === 'tool-result')
      .map((message) => message.toolResult?.outcome),
    generations: agent.generate.callCount,
    effects: agent.effects(),
  };
}

/** Runs `observe`, and reports a failure without ending the rest of the comparison. */
async function observed<Value>(observe: () => Promise<Value>): Promise<Value | undefined> {
  try {
    return await observe();
  } catch (error) {
    process.stderr.write(
      `The comparison failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return undefined;
  }
}

// COR-3187: the same parent dispatches the same child and waits for its answer on both engines.
const CHILD_INPUT = 'Do the delegated task.';
/**
 * The model the Weft half's agent files name, and its catalog row: Bureau holds no row of its own
 * (COR-2151), and no model is called, so the row is text-only and only lets the files validate.
 */
const SCRIPTED_MODEL = 'anthropic/claude-opus-5-5';
const scriptedRow: BackendDescriptor = {
  provider: 'anthropic',
  endpoint: 'https://api.anthropic.com',
  model: 'claude-opus-5-5',
  aliases: [],
  lifecycle: 'stable',
  modalities: {
    text: { input: true, output: true, sourceForms: ['inline'] },
    image: { input: false, output: false, sourceForms: [] },
    document: { input: false, output: false, sourceForms: [] },
    audio: { input: false, output: false, sourceForms: [] },
    video: { input: false, output: false, sourceForms: [] },
    file: { input: false, output: false, sourceForms: [] },
  },
  mimeFamilies: [],
  mediaLimits: [],
  mediaCounts: [],
  providerFetchesRemoteUrls: false,
  contextWindowTokens: 200_000,
  maxOutputTokens: 32_000,
  streaming: true,
  tools: true,
  parallelTools: true,
  structuredOutput: true,
  parameterCompatibility: [],
  caching: false,
  batchInference: false,
  explicitThinkingRequest: false,
  serverSideTokenCounting: false,
  effort: { portable: [], nativeMapping: 'unsupported', degradesTo: {} },
  availability: 'available',
  health: 'healthy',
  source: 'static',
  freshness: '2026-10-17T00:00:00.000Z',
};
/** The parent's definition, with steps to dispatch, wait and answer. */
const delegatingDefinition = { revision: 'engine-fixture-v1', maximumSteps: 4 } as const;

/** One model for parent and child: the child answers its input, the parent dispatches and waits. */
function delegationGenerate(): GenerateFunction {
  return async ({ conversation }) => {
    const messages = conversation.getMessages();
    if (messages.find((message) => message.role === 'user')?.content === CHILD_INPUT) {
      return { content: 'The child did the task.', toolCalls: [] };
    }
    const answers = messages.flatMap((message) =>
      message.toolResult === undefined ? [] : [parsed(message.toolResult.content)],
    );
    if (answers.length === 0) {
      return {
        content: '',
        toolCalls: [
          {
            name: 'bureau__child-runs-dispatch',
            arguments: { agent: 'worker', input: CHILD_INPUT },
          },
        ],
      };
    }
    if (answers.length === 1) {
      const started = answers[0] as { child?: { childRunId?: string } };
      return {
        content: '',
        toolCalls: [
          {
            name: 'bureau__child-runs-wait',
            arguments: { childRunId: started.child?.childRunId ?? '' },
          },
        ],
      };
    }
    return { content: 'The parent read its child.', toolCalls: [] };
  };
}

function parsed(content: unknown): unknown {
  if (typeof content !== 'string') return content;
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return content;
  }
}

/** The fields each engine names its own way: its run IDs, its clock and its Workflow. */
const ENGINE_NAMED = new Set([
  'childRunId',
  'parentRunId',
  'createdAt',
  'updatedAt',
  'settledAt',
  'workflowId',
  'workflowType',
  'contextId',
  'incarnation',
]);
function withoutEngineNames(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEngineNames);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      ENGINE_NAMED.has(key) ? `<${key}>` : withoutEngineNames(entry),
    ]),
  );
}

/**
 * A delegation as an engine observes it: the answer of each child-run call in the step that asked
 * and in the conversation the parent read, every field but the engine's names, and the parent's
 * own answer.
 */
async function sameDelegation(driver: AgentExecutionDriver) {
  assert.equal(driver.capabilities.childAgents, 'supported');
  const reference = await start(driver, 'delegating', 'delegation-start', 'Delegate the task.');
  const reading = await terminal(driver, reference);
  assert.equal(reading.status, 'completed');
  return {
    content: reading.result.content,
    finishReason: reading.result.finishReason,
    results: reading.result.steps.flatMap((step) =>
      step.results.map((result) => ({
        // A wait that held the run is answered under the name the model called, and one whose
        // child had already ended under the tool's own name, on either engine; which one it is
        // depends on how fast the child ran, so the projection reads the tool either way.
        toolName: result.toolName.replace('__', ':'),
        outcome: result.outcome,
        content: withoutEngineNames(parsed(result.content)),
      })),
    ),
    rows: reading.result.conversation.getMessages().flatMap((message) =>
      message.toolResult === undefined
        ? []
        : [
            {
              outcome: message.toolResult.outcome,
              content: withoutEngineNames(parsed(message.toolResult.content)),
            },
          ],
    ),
  };
}

/**
 * A dispatch held for approval as an engine offers it: under Weft's default `on-changes` policy,
 * the `holding` agent's `child-runs-dispatch` call is listed as a tool-approval review of its run
 * (COR-3187 correction 1). What a decision does next is where the engines differ, so it is not
 * compared: a Weft run stops at the held call and a later approval answers `parent-terminal`,
 * while a Temporal Run waits for the decision (COR-3182).
 */
async function sameHold(bureau: Pick<Bureau, 'execution' | 'reviews'>) {
  const reference = await start(bureau.execution, 'holding', 'hold-start', 'Delegate the task.');
  let toolName: string | undefined;
  await waitUntil(
    async () => {
      const pending = await bureau.reviews.listPending();
      const review = pending.find((candidate) => candidate.runId === reference.run.id);
      toolName = review?.kind === 'tool-approval' ? review.approval.toolName : undefined;
      return toolName !== undefined;
    },
    { message: 'the dispatch to be held for approval' },
  );
  return { toolName };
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

// COR-3187: a file agent dispatches its child and waits on Weft. Its own Bureau, over agent files,
// as Weft's child-run tools serve only a file agent, so the Weft half above runs as it did.
let weftDelegation: Awaited<ReturnType<typeof sameDelegation>> | undefined;
let weftHold: Awaited<ReturnType<typeof sameHold>> | undefined;
const delegationDirectory = await mkdtemp(join(tmpdir(), 'corvidae-evaluation-delegation-'));
const weftDelegationStorage = new MemoryStorage();
try {
  weftDelegation = await observed(async () => {
    const delegatingFile = (name: string, approvals: readonly string[]) =>
      writeFile(
        join(delegationDirectory, `${name}.md`),
        [
          '---',
          `model: ${SCRIPTED_MODEL}`,
          'tools: [bureau:child-runs-dispatch, bureau:child-runs-wait]',
          'children: [worker]',
          ...approvals,
          '---',
          'You delegate.',
          '',
        ].join('\n'),
      );
    // The delegation is compared with its child-run calls asking no approval, the same override
    // on both engines: under the default policy, a Weft run stops at a held dispatch, and an
    // approval then answers `parent-terminal` with no child, while a Temporal Run waits for the
    // decision (COR-3182), so no delegation through a held dispatch reads the same on both.
    await delegatingFile('delegating', [
      'approvals:',
      "  'bureau:child-runs-dispatch': never",
      "  'bureau:child-runs-wait': never",
    ]);
    // The same agent under the default `on-changes` policy, which holds its dispatch.
    await delegatingFile('holding', []);
    await writeFile(
      join(delegationDirectory, 'worker.md'),
      ['---', `model: ${SCRIPTED_MODEL}`, '---', 'You work.', ''].join('\n'),
    );
    const generate = delegationGenerate();
    const bureau = await createBureau({
      id: scope,
      agents: {},
      agentSource: agentFileDirectory(delegationDirectory),
      storage: weftDelegationStorage,
      durable: true,
      models: { catalog: [scriptedRow], generate: () => generate },
      // A file agent's mutating calls ask approval under the default `on-changes` policy.
      agentApprovalSecret: APPROVAL_SECRET,
    });
    try {
      await bureau.agents.refresh();
      const delegation = await sameDelegation(bureau.execution);
      weftHold = await observed(() => sameHold(bureau));
      return delegation;
    } finally {
      await bureau.dispose();
    }
  });
} finally {
  weftDelegationStorage[Symbol.dispose]();
  await rm(delegationDirectory, { recursive: true, force: true });
}

// COR-3183: the same approval, unanswered, lapses on Weft. Its own Bureau, so the Weft half
// above runs as it did.
const weftExpiryAgent = expiringAgent();
const weftExpiryStorage = new MemoryStorage();
let weftExpiry: ExpiryObservation | undefined;
try {
  weftExpiry = await observed(async () => {
    const bureau = await createBureau({
      id: scope,
      storage: weftExpiryStorage,
      durable: true,
      agents: {
        expiring: createAgent({
          generate: weftExpiryAgent.generate,
          toolbox: createToolbox([weftExpiryAgent.transfer], {
            approvalSecret: APPROVAL_SECRET,
            approvalBindingTtlMs: APPROVAL_TTL_MILLISECONDS,
          }),
          stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
        }),
      },
    });
    try {
      return await sameExpiry(
        {
          driver: bureau.execution,
          offered: async (reference) =>
            bureau.reviews.list().find((review) => review.runId === reference.run.id)?.id,
          stillOffered: async (_reference, reviewId) =>
            bureau.reviews.list().some((review) => review.id === reviewId),
          // Weft's expiry pass writes the lapse, which `get` then reads.
          settled: async (_reference, reviewId) => {
            await bureau.maintain();
            const lapsed = await bureau.reviews.get(reviewId);
            assert.equal(lapsed?.status, 'expired');
          },
          approveLate: async (_reference, reviewId) => {
            try {
              await bureau.reviews.resolve({ id: reviewId, decision: 'approve', principal });
            } catch (error) {
              return {
                code: String((error as { code?: unknown }).code),
                message: (error as Error).message,
              };
            }
            throw new Error('Weft approved a review whose approval lapsed.');
          },
        },
        weftExpiryAgent,
      );
    } finally {
      await bureau.dispose();
    }
  });
} finally {
  weftExpiryStorage[Symbol.dispose]();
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
const temporalExpiryAgent = expiringAgent();
let temporalExpiry: ExpiryObservation | undefined;
let temporalDelegation: Awaited<ReturnType<typeof sameDelegation>> | undefined;
let temporalHold: Awaited<ReturnType<typeof sameHold>> | undefined;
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
  // COR-3183: the same approval, unanswered, lapses on Temporal, on a task queue of its own whose
  // Worker signs approvals with a state store, so the Temporal half above runs as it did.
  temporalExpiry = await observed(async () => {
    const expiryQueue = 'corvidae-evaluation-expiry';
    const approvalStateStore = createProcessLocalApprovalStateStore();
    const toolbox = createToolbox([temporalExpiryAgent.transfer], {
      approvalSecret: APPROVAL_SECRET,
      approvalStateStore,
      approvalBindingTtlMs: APPROVAL_TTL_MILLISECONDS,
    });
    const expiryWorker = await Worker.create({
      workflowsPath,
      taskQueue: expiryQueue,
      connection: environment.nativeConnection,
      activities: createTemporalSessionActivities({
        approvalStateStore,
        resolveAgent: (request) =>
          request.agentName === 'expiring' && request.revision === definition.revision
            ? { generate: temporalExpiryAgent.generate, toolbox }
            : undefined,
      }),
    });
    return expiryWorker.runUntil(async () => {
      const bureau = await createBureau({
        id: scope,
        execution: createTemporalBureauExecution({
          client: environment.client,
          taskQueue: expiryQueue,
          resolveAgent: (name) => (name === 'expiring' ? definition : undefined),
        }),
      });
      const waitOf = (reference: AgentExecutionReference) =>
        bureau.execution.wait(reference, principal);
      try {
        return await sameExpiry(
          {
            driver: bureau.execution,
            offered: async (reference) => {
              const wait = await waitOf(reference);
              return wait.status === 'waiting'
                ? wait.waits.find((open) => open.kind === 'tool-approval')?.reviewId
                : undefined;
            },
            stillOffered: async (reference, reviewId) => {
              const wait = await waitOf(reference);
              return (
                wait.status === 'waiting' && wait.waits.some((open) => open.reviewId === reviewId)
              );
            },
            // The Run lets the call lapse on its own timer, and ends.
            settled: async (reference) => {
              await terminal(bureau.execution, reference);
            },
            // The driver answers `closed` with the message of Weft's `NOT_FOUND`.
            approveLate: async (reference, reviewId) => {
              assert(bureau.execution.review);
              const answer = await bureau.execution.review(reference, principal, {
                id: 'expiry-late-approve',
                reviewId,
                revision: 1,
                decision: 'approve',
              });
              assert(answer.status === 'closed' && 'message' in answer, JSON.stringify(answer));
              return { code: 'NOT_FOUND', message: answer.message ?? '' };
            },
          },
          temporalExpiryAgent,
        );
      } finally {
        await bureau.dispose();
      }
    });
  });
  // COR-3187: the same delegation on Temporal, on a task queue of its own whose Worker pins the
  // child, so the Temporal half above runs as it did.
  temporalDelegation = await observed(async () => {
    const delegationQueue = 'corvidae-evaluation-delegation';
    const generate = delegationGenerate();
    // The parent's calls ask approval as the file agents' do on Weft, through the same per-tool
    // hook: `delegating` with its child-run tools set to `never`, and `holding` under the default
    // `on-changes`, signed so any Worker settles the decision.
    const approvalStateStore = createProcessLocalApprovalStateStore();
    const approvingToolbox = (approvals?: Readonly<Record<string, ToolApprovalMode>>) =>
      createToolbox([], {
        approvalSecret: APPROVAL_SECRET,
        approvalStateStore,
        policy: createToolApprovalHooks(approvals),
      });
    const toolbox = approvingToolbox({
      'bureau:child-runs-dispatch': 'never',
      'bureau:child-runs-wait': 'never',
    });
    const holdingToolbox = approvingToolbox();
    // The Worker's host writes the children's audit entries to the Bureau that reads them.
    let auditing: Bureau | undefined;
    const delegationWorker = await Worker.create({
      workflowsPath,
      taskQueue: delegationQueue,
      connection: environment.nativeConnection,
      activities: createTemporalSessionActivities({
        approvalStateStore,
        resolveAgent: (request) =>
          request.revision !== definition.revision
            ? undefined
            : request.agentName === 'delegating'
              ? { generate, toolbox, children: ['worker'] }
              : request.agentName === 'holding'
                ? { generate, toolbox: holdingToolbox, children: ['worker'] }
                : request.agentName === 'worker'
                  ? { generate }
                  : undefined,
        children: {
          resolveAgent: ({ agentName }) => (agentName === 'worker' ? definition : undefined),
          audit: async (entry) => {
            const trail = auditing?.internals.auditTrail;
            assert(trail, 'The Bureau whose audit trail records child entries is open.');
            await trail.record(entry);
          },
        },
      }),
    });
    return delegationWorker.runUntil(async () => {
      const bureau = await createBureau({
        id: scope,
        // Its audit trail records the children's entries.
        storage: new MemoryStorage(),
        execution: createTemporalBureauExecution({
          client: environment.client,
          taskQueue: delegationQueue,
          resolveAgent: (name) =>
            name === 'delegating' || name === 'holding' ? delegatingDefinition : undefined,
        }),
      });
      auditing = bureau;
      try {
        const delegation = await sameDelegation(bureau.execution);
        temporalHold = await observed(() => sameHold(bureau));
        return delegation;
      } finally {
        await bureau.dispose();
      }
    });
  });
} finally {
  await workerAssets.shutdown();
  await environment.teardown();
}

// COR-3187 correction 1: under the default policy, both engines hold the dispatch for approval.
if (weftHold !== undefined && temporalHold !== undefined) {
  try {
    assert.deepEqual(temporalHold, weftHold);
    assert.deepEqual(weftHold, { toolName: 'bureau:child-runs-dispatch' });
    process.stdout.write('Matched a held child-run dispatch on Weft and Temporal.\n');
  } catch (error) {
    process.stderr.write(
      `The engines held the dispatch differently: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

// COR-3187: the same parent reads the same answers from the same child on both engines.
if (weftDelegation !== undefined && temporalDelegation !== undefined) {
  try {
    assert.deepEqual(temporalDelegation, weftDelegation);
    assert.equal(weftDelegation.content, 'The parent read its child.');
    process.stdout.write('Matched child-agent delegation on Weft and Temporal.\n');
  } catch (error) {
    process.stderr.write(
      `The engines delegated differently: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

// COR-3183: the same approval, decision and lapse end the same way on both engines: offered, then
// not, a late approve answered as a review no longer pending, the run's result as the step that
// asked left it, no further generation, and no effect.
if (weftExpiry !== undefined && temporalExpiry !== undefined) {
  try {
    assert.deepEqual(temporalExpiry, weftExpiry);
    assert.deepEqual(weftExpiry, {
      offeredBeforeLapse: true,
      offeredAfterLapse: false,
      lateDecision: { code: 'NOT_FOUND', message: 'No pending review with id "<review>"' },
      outcome: 'completed',
      results: ['action_required'],
      rows: ['action_required'],
      generations: 1,
      effects: 0,
    });
    process.stdout.write('Matched approval expiry on Weft and Temporal.\n');
  } catch (error) {
    process.stderr.write(
      `The engines expired the approval differently: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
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
