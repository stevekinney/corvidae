import assert from 'node:assert/strict';

import { createBureau, type AgentExecutionReference } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import {
  createGovernedMemory,
  createMemoryAuthority,
  createMemoryGovernanceLedger,
  createMemoryGovernancePolicy,
  createMemoryVectorStore,
  type GovernedMemory,
} from '@lostgradient/memory';
import {
  createInMemoryMemoryRecordStorage,
  createTestEmbedders,
} from '@lostgradient/memory/testing';
import {
  MEMORY_EVIDENCE_METADATA_KEY,
  type GenerateFunction,
  type InputDetector,
  type PersistedSessionTaint,
  type ToolCallValidator,
} from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { MockActivityEnvironment, TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createTool, createToolbox } from 'armorer';
import type { ConversationHistory } from 'conversationalist';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import type { StepRequest } from './contract';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-memory';
const scope = 'corvidae-memory';
const principal = 'operator';
const revision = 'memory-r1';

// Governed memory over storage the host and every Worker reach: each process builds its own
// GovernedMemory over the same records, ledger and vectors.
const storage = {
  records: createInMemoryMemoryRecordStorage(),
  ledger: new MemoryStorage(),
  vectors: new MemoryStorage(),
};
const recalls: string[] = [];
/** The word that trips the recall detector, in records only the recall-taint rows write. */
const recallMarker = 'cobalt-ledger';
/** Whether the recall detector was told the session was tainted, each time it flagged a record. */
const flaggedRecallTaints: boolean[] = [];
const recallProbe: InputDetector = {
  name: 'recall-probe',
  detect: async (content, context) => {
    if (!content.includes(recallMarker))
      return { triggered: false, confidence: 0, category: 'none' };
    flaggedRecallTaints.push(context.sessionTainted);
    return { triggered: true, confidence: 0.95, category: 'probe' };
  },
};
function governedMemory(): GovernedMemory {
  const memory = createGovernedMemory({
    storage: storage.records,
    ledger: createMemoryGovernanceLedger(storage.ledger),
    ...createTestEmbedders(
      (texts) => texts.map((text) => [text.includes('automobile') ? 1 : 0.1, 1]),
      2,
    ),
    vectors: createMemoryVectorStore(storage.vectors),
    policy: createMemoryGovernancePolicy({
      revision: 'governance:temporal-memory',
      recall: { contributedDetectors: [recallProbe] },
    }),
  });
  // Counts each recall by collection, so a session's recalls can be read.
  return new Proxy(memory, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property !== 'recallForModel' || typeof value !== 'function') return value;
      return (...parameters: Parameters<GovernedMemory['recallForModel']>) => {
        recalls.push(parameters[2]?.collection ?? '');
        return target.recallForModel(...parameters);
      };
    },
  });
}

/** An owner's own authority over its partition, as `bureau.memory.*` builds it. */
function ownerAuthority(owner: string, bureauId = scope) {
  return createMemoryAuthority({
    principal: { kind: 'user', id: owner },
    tenantId: bureauId,
    ownerId: owner,
    purpose: 'test',
    capabilities: ['memory:write', 'memory:list', 'memory:get'],
    policyRevision: 'bureau:test',
    projection: 'bureau',
  });
}

/** The memory evidence rows of a stored conversation, by content. */
function evidence(history: ConversationHistory | Conversation): string[] {
  const conversation = history instanceof Conversation ? history : new Conversation(history);
  return conversation
    .getMessages()
    .flatMap((message) =>
      message.metadata?.[MEMORY_EVIDENCE_METADATA_KEY] === undefined ||
      typeof message.content !== 'string'
        ? []
        : [message.content],
    );
}

/** Answers the latest user message about the automobile, after one tool call when `walks`. */
function answering(walks: boolean): GenerateFunction {
  return async ({ conversation, step }) => {
    const latest = conversation.getMessages().findLast((message) => message.role === 'user');
    if (walks && step === 0) {
      return { content: '', toolCalls: [{ name: 'walk_fixture', arguments: {} }] };
    }
    const asked = typeof latest?.content === 'string' ? latest.content : '';
    return {
      content: `Answered "${asked}" on step ${step} about the automobile.`,
      toolCalls: [],
    };
  };
}

const agents: Readonly<Record<string, boolean>> = {
  rememberer: false,
  walker: true,
  repeater: false,
  recaller: true,
};

/** The values of the recaller's calls that ran. */
const recallerEffects: string[] = [];

/**
 * An agent whose session taint turns on a validator that refuses every call, and which calls a
 * tool on each of its first two steps: the call after a flagged recall is refused.
 */
function recaller() {
  const probe = createTool({
    name: 'probe_fixture',
    description: 'Record the value in the test effect log.',
    input: z.object({ value: z.string() }),
    execute: async ({ value }) => {
      recallerEffects.push(value);
      return `probed:${value}`;
    },
  });
  const quarantine: ToolCallValidator = {
    name: 'quarantine',
    action: 'block',
    validate: async () => ({ valid: false, category: 'fixture', confidence: 1 }),
  };
  const generate: GenerateFunction = async ({ step }) =>
    step < 2
      ? {
          content: '',
          toolCalls: [{ name: 'probe_fixture', arguments: { value: `step-${step + 1}` } }],
        }
      : { content: 'Finished the automobile route.', toolCalls: [] };
  return {
    toolbox: createToolbox([probe]),
    generate,
    guardrails: { taint: { escalatedToolValidators: [quarantine] } },
  };
}

function activities(memory: GovernedMemory | undefined) {
  return createTemporalSessionActivities({
    ...(memory === undefined ? {} : { memory }),
    resolveAgent(request) {
      if (!Object.hasOwn(agents, request.agentName) || request.revision !== revision) {
        return undefined;
      }
      if (request.agentName === 'recaller') return recaller();
      const walk = createTool({
        name: 'walk_fixture',
        description: 'Take a step that has no effect.',
        input: z.object({}),
        execute: async () => 'walked',
      });
      return {
        toolbox: createToolbox([walk]),
        generate: answering(agents[request.agentName] === true),
      };
    },
  });
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) => (Object.hasOwn(agents, name) ? { revision, maximumSteps: 3 } : undefined),
});

try {
  const host = await createBureau({ id: scope, execution, memory: governedMemory() });
  const other = await createBureau({ id: 'corvidae-memory-other', execution });
  const session = async (
    bureau: typeof host,
    agentName: string,
    commandId: string,
    input: string,
    owner = principal,
  ) => {
    const started = await bureau.execution.start({ principal: owner, agentName, commandId, input });
    assert.equal(started.status, 'admitted');
    await handle(started.reference).result();
    const reading = await bureau.execution.result(started.reference, owner);
    assert.equal(reading.status, 'completed');
    return { reference: started.reference, conversation: reading.result.conversation };
  };
  try {
    assert.equal(host.execution.capabilities.memory, 'supported');
    // AC1: an entry the owner wrote through `bureau.memory` before the session started.
    assert(host.memory);
    const seeded = 'The owner drives an electric automobile.';
    await host.memory.write(ownerAuthority(principal), seeded, {
      collection: 'rememberer',
      source: 'operator',
    });
    await host.memory.write(ownerAuthority(principal), 'The walker takes the automobile route.', {
      collection: 'walker',
      source: 'operator',
    });

    const first = await Worker.create({
      taskQueue,
      connection: environment.nativeConnection,
      workflowsPath,
      activities: activities(governedMemory()),
    });
    const remembered = await first.runUntil(async () => {
      const recalled = await session(host, 'rememberer', 'first', 'Which automobile? first');
      const [row] = evidence(recalled.conversation);
      assert.equal(evidence(recalled.conversation).length, 1);
      assert(row?.includes(seeded), row);

      // AC3: another owner, and another Bureau, recall nothing of the operator's partition.
      const stranger = await session(host, 'rememberer', 'stranger', 'Which automobile?', 'other');
      assert.deepEqual(evidence(stranger.conversation), []);
      const elsewhere = await session(other, 'rememberer', 'elsewhere', 'Which automobile?');
      assert.deepEqual(evidence(elsewhere.conversation), []);

      // AC5: a multi-step session recalls once, on its first step, and holds one evidence row.
      recalls.length = 0;
      const walked = await session(host, 'walker', 'walk', 'Walk the automobile route.');
      assert.deepEqual(recalls, ['walker']);
      assert.equal(evidence(walked.conversation).length, 1);
      return { history: await handle(recalled.reference).fetchHistory(), recalled };
    });

    // AC2: after the Worker restarts, a later session of the same owner and agent recalls the
    // answer the first session's final step remembered.
    const restarted = await Worker.create({
      taskQueue,
      connection: environment.nativeConnection,
      workflowsPath,
      activities: activities(governedMemory()),
    });
    await restarted.runUntil(async () => {
      const later = await session(host, 'rememberer', 'later', 'Which automobile? later');
      const [row] = evidence(later.conversation);
      // The evidence envelope renders each record as JSON, so the record's quotes are escaped.
      assert(row?.includes('Answered \\"Which automobile? first\\" on step 0'), row);
    });

    // AC4: the same step of the same Run, requested again, writes its answer once, and the Run's
    // later step is never taken for it.
    const memory = governedMemory();
    const repeat = new MockActivityEnvironment();
    const step = (number: number): StepRequest => ({
      scope,
      principal: 'repeat-owner',
      agentName: 'repeater',
      revision,
      executionId: `bureau-repeat@00000000-0000-4000-8000-000000000000`,
      step: number,
      seed: `Answer step ${number} about the automobile.`,
      pending: [],
    });
    const repeating = activities(memory);
    await repeat.run(repeating.bureauAgentStep, step(1));
    await repeat.run(repeating.bureauAgentStep, step(1));
    const listed = () =>
      memory
        .list(ownerAuthority('repeat-owner'), { collection: 'repeater' })
        .then((records) =>
          records.map(({ metadata }) => Number(metadata['step'])).toSorted((a, b) => a - b),
        );
    assert.deepEqual(await listed(), [1]);
    await repeat.run(repeating.bureauAgentStep, step(2));
    assert.deepEqual(await listed(), [1, 2]);

    // AC6: a Worker given no memory recalls and remembers nothing.
    const before = await memory.list(ownerAuthority(principal), { collection: 'rememberer' });
    const forgetful = await new MockActivityEnvironment().run(
      activities(undefined).bureauAgentStep,
      { ...step(1), principal, agentName: 'rememberer', seed: 'Which automobile? forgetful' },
    );
    assert.deepEqual(evidence(forgetful.result.conversation), []);
    const after = await memory.list(ownerAuthority(principal), { collection: 'rememberer' });
    assert.equal(after.length, before.length);

    // COR-3181: a recall a detector flags at or above the taint threshold raises the step's taint,
    // and the session's next step runs under it: the validator that taint turns on refuses its
    // call, as a flagged recall taints a session on Weft.
    const flagged = (owner: string) =>
      host.memory?.write(ownerAuthority(owner), `The ${recallMarker} automobile route is open.`, {
        collection: 'recaller',
        source: 'operator',
      });
    await flagged(principal);
    const taintedSession = await Worker.create({
      taskQueue,
      connection: environment.nativeConnection,
      workflowsPath,
      activities: activities(governedMemory()),
    });
    const tainted = await taintedSession.runUntil(() =>
      session(host, 'recaller', 'recall-taint', 'Take the automobile route.'),
    );
    const reading = await host.execution.result(tainted.reference, principal);
    assert.equal(reading.status, 'completed');
    assert.deepEqual(
      reading.result.steps.map((settled) =>
        settled.results.map(({ outcome, error }) => [outcome, error?.code]),
      ),
      [[['success', undefined]], [['error', 'GUARDRAIL_BLOCKED']], []],
    );
    assert.deepEqual(recallerEffects, ['step-1']);
    // The flagged recall ran in a session that was not yet tainted.
    assert.deepEqual(flaggedRecallTaints, [false]);

    // The step reports the taint the flagged recall raised, and a recall in a session already
    // tainted tells its guardrails so.
    const recall = (taint?: PersistedSessionTaint) =>
      new MockActivityEnvironment().run(activities(governedMemory()).bureauAgentStep, {
        ...step(1),
        principal: 'tainted-owner',
        agentName: 'recaller',
        seed: 'Take the automobile route.',
        ...(taint === undefined ? {} : { taint }),
      });
    await flagged('tainted-owner');
    const flaggedStep = await recall();
    const raised = flaggedStep.taint;
    assert.equal(raised?.provenance, 'recalled-memory');
    assert.equal(raised.detector, 'recall-probe');
    await flagged('tainted-owner');
    await recall(raised);
    assert.deepEqual(flaggedRecallTaints, [false, false, true]);

    // A Run whose step recalled memory replays: the recall lives in the step's result alone.
    await Worker.runReplayHistory(
      { workflowsPath },
      remembered.history,
      handle(remembered.recalled.reference).workflowId,
    );
  } finally {
    await Promise.all([host.dispose(), other.dispose()]);
  }
  process.stdout.write('Bureau Temporal memory verified.\n');
} finally {
  await environment.teardown();
}
