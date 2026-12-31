/**
 * COR-1934 — the class test. A chat that uses every content-bearing feature, each with a sentinel
 * of its own, is deleted; a scan of EVERY key and value in the SQLite store then finds none of its
 * sentinels, audit entries included, and every sentinel of a second chat is still there.
 *
 * `chat-delete-purge.test.ts` covers the ordering and failure matrix with an answer and an input
 * only. This test exists because a purge list tested with a chat that uses nothing else passes
 * vacuously: the feature a list forgets is the feature the test chat never used.
 */
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { quietFor } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox, type Toolbox } from 'armorer';
import {
  createAgent,
  stopWhen,
  withBackendDescriptors,
  type GenerateFunction,
} from '@lostgradient/operative';
import type { AgentDefinitions } from './agent-catalog';
import {
  createGovernedMemory,
  createMemoryGovernanceLedger,
  createMemoryGovernancePolicy,
  createWeftMemoryRecordStorage,
  createMemoryVectorStore,
} from '@lostgradient/memory';
import { createMockEmbedder, createTestEmbedders } from '@lostgradient/memory/testing';
import { createBureau } from './create-bureau';
import { notificationOutboxKey } from './notifications/notification-outbox';
import { createDurableAssetStorage } from './assets/storage';
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createBureauHandler } from './http/create-bureau-handler.ts';
import {
  createManualSleep,
  createReceiver,
  type ReceiverScript,
  SIGNING_SECRET,
} from './hooks/hooks.test-support.ts';
import { message, type Json } from './http/a2a-mount.test-support.ts';
import { authentication } from './http/management/management-fixtures.test-support.ts';
import { waitForCondition } from './test';
import { createSqliteStorageFixture, type BureauStorageFixture } from './test/storage-fixtures';
import { base64Of, pngBytes, textBytes } from './testing/asset-fixtures.test-support.ts';
import type { Bureau } from './bureau-types/facade';
import { INTERACTIVE_SURFACE_CONTRACT_VERSION } from './interactive-surface/types';
import {
  BUREAU_RESERVED_KEY_FAMILIES,
  type ReservedKeyFamily,
  SHARED_KEY_FAMILIES_OF_A_CHAT,
} from './reserved-key-prefixes';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

/** What each content-bearing feature of a chat holds, by name; every chat has values of its own. */
type Sentinels = Readonly<Record<string, string>>;

/**
 * The kind of chat: one that uses tools and reviews a tool's approval, one that asks a person, or
 * one whose run fails (which writes an owner notification quoting the failure, COR-1953).
 */
type ChatKind = 'approval' | 'question' | 'failure';

function sentinelsOf(tag: string, kind: ChatKind): Sentinels {
  if (kind === 'failure') {
    return { a2aMessage: `A2AMESSAGE${tag}`, failureMessage: `FAILUREMESSAGE${tag}` };
  }
  const common = {
    a2aMessage: `A2AMESSAGE${tag}`,
    a2aFollowUp: `A2AFOLLOWUP${tag}`,
    /** The name of a file sent inline with the follow-up, which the send's receipt keeps. */
    fileName: `FILENAME${tag}`,
    /** The bytes of that file, which the asset store keeps. */
    fileBytes: `FILEBYTES${tag}`,
    input: `SESSIONINPUT${tag}`,
    surfaceSummary: `SURFACESUMMARY${tag}`,
    surfaceData: `SURFACEDATA${tag}`,
    answer: `FINALANSWER${tag}`,
  };
  return kind === 'approval'
    ? {
        ...common,
        toolParameters: `TOOLPARAMETERS${tag}`,
        toolResult: `TOOLRESULT${tag}`,
        approvalAsked: `APPROVALASKED${tag}`,
        approvalArguments: `APPROVALARGUMENTS${tag}`,
        approvalReason: `APPROVALREASON${tag}`,
        approvalFinalReason: `APPROVALFINALREASON${tag}`,
      }
    : {
        ...common,
        humanPrompt: `HUMANPROMPT${tag}`,
        humanPayload: `HUMANPAYLOAD${tag}`,
        childInput: `CHILDINPUT${tag}`,
        childOutcome: `CHILDOUTCOME${tag}`,
      };
}

/** The plaintext of a question chat's secret field, which must never be stored in clear. */
const secretOf = (tag: string) => `PLAINTEXT-PASSWORD-${tag}`;

const ASSET_BLOB_PREFIX = 'asset:v1:blob:';
const ASSET_RECORD_PREFIX = 'asset:v1:record:';
const MEMORY_RECORD_PREFIX = 'app:agent-bureau:memory:v1:';

const ALICE = 'api-key:alice';
const OPERATOR = 'api-key:operator';
const disposables: Bureau[] = [];
const fixtures: BureauStorageFixture[] = [];

async function disposeWorlds() {
  try {
    for (const bureau of disposables.splice(0)) await bureau.dispose();
  } finally {
    for (const fixture of fixtures.splice(0)) await fixture.dispose();
  }
}

/** Every key of the store with its value read as text, so a sentinel is found anywhere. */
async function scan(fixture: BureauStorageFixture): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  for await (const [key, value] of fixture.storage.scan('')) {
    const text = Buffer.from(value).toString('latin1');
    // An asset's bytes are stored base64: decoded, so a sentinel inside them is found.
    entries.set(
      key,
      key.startsWith(ASSET_BLOB_PREFIX) ? Buffer.from(text, 'base64').toString('latin1') : text,
    );
  }
  return entries;
}

function holding(entries: Map<string, string>, needle: string): string[] {
  return [...entries]
    .filter(([key, value]) => key.includes(needle) || value.includes(needle))
    .map(([key]) => key);
}

/**
 * Whether the only place `needle` is stored is a `session.deleted` audit entry: the record of a
 * deleted chat keeps the chat's title, which is its first message cut to 80 characters (COR-2018).
 */
function heldOnlyAsDeletionTitle(entries: Map<string, string>, needle: string): boolean {
  const keys = holding(entries, needle);
  return (
    keys.length > 0 &&
    keys.every(
      (key) =>
        key.startsWith('audit:') &&
        key.includes(':session:') &&
        (JSON.parse(entries.get(key)!) as { type?: string }).type === 'session.deleted',
    )
  );
}

/** The key prefix of each family, so a failure names the family that kept a sentinel. */
function familiesHolding(entries: Map<string, string>, needle: string): string[] {
  return [...new Set(holding(entries, needle).map((key) => key.split(':')[0]!))].toSorted();
}

const FAMILIES: readonly ReservedKeyFamily[] = [
  ...BUREAU_RESERVED_KEY_FAMILIES,
  ...SHARED_KEY_FAMILIES_OF_A_CHAT,
];

/** The family a key belongs to, by its longest matching prefix, or `undefined` for none. */
function familyOf(key: string): ReservedKeyFamily | undefined {
  let found: ReservedKeyFamily | undefined;
  for (const family of FAMILIES) {
    if (
      key.startsWith(family.prefix) &&
      (found === undefined || family.prefix.length > found.prefix.length)
    ) {
      found = family;
    }
  }
  return found;
}

/** The ids a deleted chat is known by: its context and every run of it, children included. */
interface ChatIds {
  readonly contextId: string;
  readonly runIds: readonly string[];
}

/** Whether a key is the `session.deleted` record of the event history, its index entry or its dedupe marker. */
function isDeletionMarker(entries: Map<string, string>, key: string, value: string): boolean {
  if (key.startsWith('fleet-event:')) return value.includes('session.deleted');
  if (key.startsWith('fleet-event-by-workflow:')) {
    const event = entries.get(`fleet-event:${key.slice(key.lastIndexOf(':') + 1)}`);
    return event !== undefined && event.includes('session.deleted');
  }
  return key.startsWith('outbox-dedupe:') && key.includes(':session.deleted:');
}

/**
 * Holds every key of the store to its family's classification (COR-1934): a key no family covers
 * is a family nobody classified; a key of a `purged` family may not name a deleted chat or one of
 * its runs, in its key or its value. The one exception is the `session.deleted` record of the
 * event history, which is how a deleted chat's history is told from one that never existed.
 */
function classificationFindings(
  entries: Map<string, string>,
  deleted: readonly ChatIds[],
): string[] {
  const ids = deleted.flatMap((chat) => [chat.contextId, ...chat.runIds]);
  const findings: string[] = [];
  for (const [key, value] of entries) {
    const family = familyOf(key);
    if (family === undefined) {
      findings.push(`unclassified family: ${key}`);
      continue;
    }
    if (family.onChatDelete !== 'purged') continue;
    if (isDeletionMarker(entries, key, value)) continue;
    const named = ids.find((id) => key.includes(id) || value.includes(id));
    if (named !== undefined) findings.push(`${family.prefix} still names ${named}: ${key}`);
  }
  return findings;
}

/**
 * The `purged` families the class test got wrong: a family its chats did not populate, which no
 * clean scan afterwards can say anything about, unless the family says why it is not exercised;
 * and a family that says so but was populated, whose reason has gone stale.
 */
function purgedFamilyFindings(entries: Map<string, string>): string[] {
  const populated = new Set<string>();
  for (const key of entries.keys()) {
    const family = familyOf(key);
    if (family !== undefined) populated.add(family.prefix);
  }
  const findings: string[] = [];
  for (const family of FAMILIES) {
    if (family.onChatDelete !== 'purged') continue;
    const isPopulated = populated.has(family.prefix);
    if (family.unexercised === undefined && !isPopulated) {
      findings.push(`${family.prefix} was not populated, and says nothing about why`);
    }
    if (family.unexercised !== undefined && isPopulated) {
      findings.push(`${family.prefix} was populated, but is declared unexercised`);
    }
  }
  return findings;
}

interface Plan {
  current: Sentinels;
  /** Awaited by a helper's run before it asks for its approval, while the run is still going. */
  beforeAsking?: (() => Promise<void>) | undefined;
}

interface World {
  readonly bureau: Bureau;
  readonly fixture: BureauStorageFixture;
  /** The endpoint the world's webhook hook delivers to, and the id of that hook (COR-1953). */
  readonly receiver: ReturnType<typeof createReceiver>;
  readonly hookId: string;
  /** Which chat the scripted models are serving now. */
  readonly plan: Plan;
  handle(request: Request): Promise<Response>;
}

/** The three agents a chat uses, named with `suffix`: one that calls tools, one that asks, one that is delegated to. */
function agentsFor(
  suffix: string,
  helper: GenerateFunction,
  asker: GenerateFunction,
  vision: ReturnType<typeof createVendorCatalog>['descriptors'],
  tools: Parameters<typeof createToolbox>[0],
  plan: { current: Sentinels },
) {
  return {
    [`helper${suffix}`]: createAgent({
      generate: withBackendDescriptors(helper, vision),
      toolbox: createToolbox(tools, {
        approvalSecret: 'chat-purge-secret',
        approvalPolicy: { mode: 'on-mutation' },
      }) as unknown as Toolbox,
      stopWhen: stopWhen.some(stopWhen.toolOutcome('action_required'), stopWhen.noToolCalls()),
    }),
    // A plain toolbox: the question tool is only offered where no approval policy needs a
    // versioned definition of it.
    [`asker${suffix}`]: createAgent({
      generate: withBackendDescriptors(asker, vision),
      stopWhen: stopWhen.noToolCalls(),
    }),
    // The agent a chat delegates to.
    [`worker${suffix}`]: createAgent({
      generate: async () => ({ content: plan.current['childOutcome'] ?? '', toolCalls: [] }),
      stopWhen: stopWhen.noToolCalls(),
    }),
    // The agent whose run fails with the chat's failure message (COR-1953): the failure is quoted
    // by the owner's notification.
    [`breaker${suffix}`]: createAgent({
      generate: async () => {
        throw new Error(plan.current['failureMessage'] ?? 'failed');
      },
      stopWhen: stopWhen.noToolCalls(),
    }),
  };
}

/** A Bureau over SQLite with two agents: one calls tools and is gated by approvals, one asks a person. */
async function openWorld(
  hooks: {
    readonly script?: ReceiverScript;
    readonly sleep?: (milliseconds: number) => Promise<void>;
    /** A fixture an earlier world used, reopened: the Bureau after a restart. */
    readonly restartOf?: BureauStorageFixture;
  } = {},
): Promise<World> {
  const receiver = createReceiver(hooks.script);
  const fixture = hooks.restartOf ?? createSqliteStorageFixture();
  if (hooks.restartOf === undefined) fixtures.push(fixture);
  const plan: Plan = { current: sentinelsOf('start', 'approval') };
  const lookup = createTool({
    name: 'lookup-order',
    version: '1.0.0',
    description: 'Look an order up',
    input: z.object({ orderId: z.string() }),
    metadata: { readOnly: true },
    execute: async () => ({ status: plan.current['toolResult'] }),
  });
  const refund = createTool({
    name: 'issue-refund',
    version: '1.0.0',
    description: 'Refund an order',
    input: z.object({ orderId: z.string() }),
    metadata: { mutates: true },
    execute: async ({ orderId }) => ({ refunded: orderId }),
  });
  /** Each chat's model calls, counted from the chat's own answer sentinel. */
  const calls = new Map<string, number>();
  const nextCall = () => {
    const key = plan.current['answer']!;
    calls.set(key, (calls.get(key) ?? 0) + 1);
    return calls.get(key)!;
  };
  const toolCall = (id: string, name: string, args: object): ReturnType<GenerateFunction> =>
    Promise.resolve({ content: '', toolCalls: [{ id, name, arguments: args }] });
  const answer = (): ReturnType<GenerateFunction> =>
    Promise.resolve({ content: plan.current['answer']!, toolCalls: [] });
  const helper: GenerateFunction = async () => {
    const call = nextCall();
    if (call === 1)
      return toolCall('call-1', 'lookup-order', { orderId: plan.current['toolParameters'] });
    if (call === 2) {
      await plan.beforeAsking?.();
      return toolCall('call-2', 'issue-refund', { orderId: plan.current['approvalAsked'] });
    }
    return answer();
  };
  const asker: GenerateFunction = async () =>
    nextCall() === 1
      ? toolCall('ask-1', 'requestHumanInput', {
          signalName: 'human-response',
          prompt: plan.current['humanPrompt'],
        })
      : answer();
  // The agents take an image, so a message's inline file is admitted as an asset.
  const vision = createVendorCatalog()
    .descriptors.filter((descriptor) => descriptor.provider === 'anthropic')
    .slice(0, 1);
  const bureau = await createBureau<AgentDefinitions>({
    id: 'chat-purge-content',
    agents: {
      ...agentsFor('', helper, asker, vision, [lookup, refund], plan),
      // The chats that are kept have agents of their own: an agent remembers across its chats, so
      // chats that share one would recall each other's answers into their conversations, a copy
      // of a deleted chat's words that no purge of the deleted chat could reach.
      ...agentsFor('-kept', helper, asker, vision, [lookup, refund], plan),
    },
    storage: fixture.storage,
    durable: true,
    durableOwnership: { ownership: 'none' },
    // A hook on the events of every run (COR-1953): its deliveries are records of the chats'
    // runs, kept for the hook's owner, and a pending one is still to be sent.
    hooks: {},
    webhooks: {
      targets: [],
      fetch: receiver.fetch,
      sleep: hooks.sleep ?? (() => Promise.resolve()),
    },
    // The answer to the question has a field the person must not see echoed back: it is stored
    // sealed, apart from the answer.
    answerEncryption: { current: await generateEncryptionKey() },
    humanInput: {
      inputSchemas: {
        'human-response': {
          type: 'object',
          properties: {
            note: { type: 'string' },
            password: { type: 'string', writeOnly: true, 'x-secret': true, minLength: 8 },
          },
          required: ['note', 'password'],
          additionalProperties: false,
        },
      },
    },
    // Over the same store as everything else, so a scan of the store finds the bytes too.
    assets: { storage: createDurableAssetStorage(fixture.storage) },
    // Governed memory over the same store: each final answer is remembered under the agent.
    memory: createGovernedMemory({
      storage: createWeftMemoryRecordStorage(fixture.storage),
      ledger: createMemoryGovernanceLedger(fixture.storage),
      ...createTestEmbedders(createMockEmbedder(64), 64),
      vectors: createMemoryVectorStore(fixture.storage),
      policy: createMemoryGovernancePolicy({ revision: 'governance:chat-purge' }),
      propagation: {
        caches: 'not-retained',
        'managed-asset-bytes': 'not-retained',
        'external-processors': 'not-retained',
      },
    }),
  });
  disposables.push(bureau);
  const handle = createBureauHandler(bureau, {
    authentication,
    a2aAgents: ['helper', 'asker', 'breaker', 'helper-kept', 'asker-kept', 'breaker-kept'],
    publicUrl: 'http://localhost',
  });
  const hook = await bureau.hooks!.create({
    url: 'https://receiver.example/hook',
    events: ['run.registered', 'run.settled', 'review.requested'],
    signingSecret: SIGNING_SECRET,
    principal: ALICE,
  });
  return { bureau, fixture, receiver, hookId: hook.id, plan, handle };
}

async function a2aSend(
  world: World,
  agent: string,
  text: string,
  extra: Json = {},
): Promise<{ id: string; contextId: string }> {
  const response = await world.handle(
    new Request(`http://localhost/a2a/${agent}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'A2A-Version': '1.0',
        'X-API-Key': 'alice-assets-key',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: { message: message(text, extra) },
      }),
    }),
  );
  const body: Json = await response.json();
  if (body.result === undefined) throw new Error(JSON.stringify(body.error));
  return body.result.task as { id: string; contextId: string };
}

/** Opens a surface on the run and fills it, so both its summary and its data are stored. */
async function useSurface(world: World, task: { id: string }, sentinels: Sentinels) {
  const { bureau } = world;
  const record = await bureau.internals.taskRegistry.record(task.id);
  if (record === undefined) throw new Error('the task has a record');
  const surfaces = bureau.surfaces!;
  const created = await surfaces.create(
    {
      type: 'surface.create',
      contractVersion: INTERACTIVE_SURFACE_CONTRACT_VERSION,
      commandId: `create-${task.id}`,
      taskId: task.id,
      surfaceId: 'confirm',
      summary: sentinels['surfaceSummary']!,
      representation: {
        kind: 'input-form',
        schema: { type: 'object', properties: { window: { type: 'string' } } },
      },
      actions: [
        {
          name: 'submit',
          intent: 'submit',
          continuation: { type: 'signal', sessionId: record.contextId, signalName: 'window' },
        },
      ],
    },
    { principal: ALICE },
  );
  expect(created).toMatchObject({ outcome: 'accepted' });
  const updated = await surfaces.update(
    {
      type: 'surface.update',
      contractVersion: INTERACTIVE_SURFACE_CONTRACT_VERSION,
      commandId: `update-${task.id}`,
      taskId: task.id,
      surfaceId: 'confirm',
      baseRevision: 1,
      data: { window: sentinels['surfaceData']! },
    },
    { principal: ALICE },
  );
  expect(updated).toMatchObject({ outcome: 'accepted' });
}

async function sendInput(world: World, task: { id: string; contextId: string }, text: string) {
  const outcome = await world.bureau.contexts.input(task.contextId, {
    id: `input-${task.id}`,
    principal: ALICE,
    deliveryMode: 'steer',
    payload: text,
  });
  expect(['admitted', 'replayed']).toContain(outcome.outcome);
}

/** The chat's run hands work to another agent, whose input and outcome are the chat's words. */
async function delegate(
  world: World,
  task: { id: string },
  sentinels: Sentinels,
  agentName: string,
): Promise<string> {
  const dispatched = await world.bureau.children.dispatch({
    parentRunId: task.id,
    agentName,
    input: sentinels['childInput']!,
  });
  if (dispatched.outcome !== 'started')
    throw new Error(`Expected a started child, got ${JSON.stringify(dispatched)}.`);
  const settled = await world.bureau.children.wait({
    parentRunId: task.id,
    childRunId: dispatched.child.childRunId,
  });
  expect(settled).toMatchObject({ outcome: 'settled' });
  return dispatched.child.childRunId;
}

async function completed(world: World, runId: string) {
  await waitForCondition(
    () => world.bureau.tasks.detail(runId)?.status === 'completed',
    `run ${runId} never completed`,
  );
}

/**
 * Drives one chat through every content-bearing feature its kind has: an A2A message starts it,
 * the agent reads through a tool or asks a person, a human decides with other arguments, a reason
 * and an answer, a person's input reaches it, an interactive surface is opened on it, and the chat
 * goes on with a second message that the agent answers.
 */
async function useEveryFeature(
  world: World,
  kind: ChatKind,
  tag: string,
  options: { readonly kept?: boolean; readonly sharedAssetId?: string } = {},
) {
  const { bureau } = world;
  const sentinels = sentinelsOf(tag, kind);
  world.plan.current = sentinels;
  const suffix = options.kept === true ? '-kept' : '';
  const agent = `${kind === 'approval' ? 'helper' : 'asker'}${suffix}`;
  // The run that asks for an approval ends with the question, so a person's input reaches it while
  // it is held just before that. A question to a person parks its run, which goes on taking input.
  world.plan.beforeAsking = async () => {
    const [going] = await bureau.internals.taskRegistry.unsettled();
    await sendInput(world, { id: going!.taskId, contextId: going!.contextId }, sentinels['input']!);
  };
  const task = await a2aSend(world, agent, sentinels['a2aMessage']!);
  world.plan.beforeAsking = undefined;
  const reviewsOf = (runId: string) =>
    bureau.reviews.list().filter((entry) => entry.runId === runId);
  await waitForCondition(() => reviewsOf(task.id).length === 1, `chat ${tag} never parked`);
  const [review] = reviewsOf(task.id);
  await useSurface(world, task, sentinels);
  if (kind === 'question') await sendInput(world, task, sentinels['input']!);
  const runIds = [task.id];

  if (kind === 'approval') {
    if (review?.kind !== 'tool-approval') throw new Error('Expected a tool approval.');
    // The first approval carries other arguments, which the policy gates again; the second is final.
    const first = await bureau.reviews.resolve({
      id: review.id,
      decision: 'approve',
      principal: OPERATOR,
      arguments: { orderId: sentinels['approvalArguments'] },
      reason: sentinels['approvalReason']!,
    });
    expect(first.superseded).toBe(true);
    await bureau.reviews.resolve({
      id: review.id,
      decision: 'approve',
      principal: OPERATOR,
      reason: sentinels['approvalFinalReason']!,
    });
  } else {
    if (review?.kind !== 'human-wait') throw new Error('Expected a question to a person.');
    // The run waits for the person, so it can hand work on.
    runIds.push(await delegate(world, task, sentinels, `worker${suffix}`));
    // Answered as a command with a structured answer: its receipt keeps the answer it admitted
    // (`TasksRespondClaim.submission`), in the `tasks.respond` ledger.
    // The secret field's plaintext is never stored in clear: it is sealed apart from the answer.
    const answered = await bureau.tasks.respond({
      taskId: task.id,
      messageId: `respond-${task.id}`,
      data: { note: sentinels['humanPayload'], password: secretOf(tag) },
      principal: OPERATOR,
      operator: true,
    });
    expect(answered.receipt).toBe('applied');
  }
  await completed(world, task.id);
  // The chat goes on: a second message in it, which the agent answers.
  // The follow-up carries a file inline: its bytes become an asset, and the send's receipt keeps
  // the file's projection (name included) for a retry.
  const followUp = await a2aSend(world, agent, sentinels['a2aFollowUp']!, {
    contextId: task.contextId,
    parts: [
      { text: sentinels['a2aFollowUp'] },
      {
        raw: base64Of(fileBytes(sentinels['fileBytes']!)),
        filename: `${sentinels['fileName']}.png`,
        mediaType: 'image/png',
      },
      // A file another chat sent, named by its route: this chat then holds a claim on it too.
      ...(options.sharedAssetId === undefined
        ? []
        : [
            {
              url: `http://localhost/assets/${options.sharedAssetId}/content`,
              mediaType: 'image/png',
              filename: 'shared.png',
            },
          ]),
    ],
  });
  expect(followUp.contextId).toBe(task.contextId);
  runIds.push(followUp.id);
  await completed(world, followUp.id);
  await bureau.maintain();
  const ids: ChatIds = { contextId: task.contextId, runIds };
  return { task, sentinels, ids };
}

/**
 * A chat whose run fails (COR-1953): the failure is quoted by the owner's notification, which the
 * Bureau writes from the run's settlement, and every event of the run is a delivery to the
 * world's hook.
 */
async function useFailingChat(
  world: World,
  tag: string,
  options: { readonly kept?: boolean } = {},
) {
  const { bureau } = world;
  const sentinels = sentinelsOf(tag, 'failure');
  world.plan.current = sentinels;
  const task = await a2aSend(
    world,
    options.kept === true ? 'breaker-kept' : 'breaker',
    sentinels['a2aMessage']!,
  );
  await waitForCondition(
    () => bureau.tasks.detail(task.id)?.status === 'error',
    `run ${task.id} never failed`,
  );
  await waitForCondition(async () => {
    const { notifications } = await bureau.notifications.list({ owner: ALICE });
    return notifications.some((entry) => entry.body?.includes(sentinels['failureMessage']!));
  }, `the failure of run ${task.id} was never notified`);
  const ids: ChatIds = { contextId: task.contextId, runIds: [task.id] };
  return { task, sentinels, ids };
}

/** Waits until every run is named by a settled delivery of the world's hook, and none is pending. */
async function deliveriesSettledFor(world: World, runIds: readonly string[]) {
  await waitForCondition(async () => {
    const deliveries = await world.bureau.hooks!.deliveries(world.hookId);
    return (
      deliveries.every((delivery) => delivery.status !== 'pending') &&
      runIds.every((runId) =>
        deliveries.some((delivery) => delivery.request?.body.includes(runId) === true),
      )
    );
  }, 'the hook never settled a delivery for every run');
}

/** A chat the test drove: its first task, the sentinels it said, and the ids it is known by. */
type Chat =
  Awaited<ReturnType<typeof useEveryFeature>> | Awaited<ReturnType<typeof useFailingChat>>;

/** A PNG header with the sentinel after it, so the file's bytes are its own and findable. */
function fileBytes(sentinel: string): Uint8Array {
  const header = pngBytes(8, 8, 0);
  const bytes = new Uint8Array(header.byteLength + sentinel.length);
  bytes.set(header);
  bytes.set(textBytes(sentinel), header.byteLength);
  return bytes;
}

/** The asset ids of the store's records whose bytes hold `needle`. */
function assetIdsHolding(entries: Map<string, string>, needle: string): string[] {
  const digests = new Set(
    [...entries]
      .filter(([key, value]) => key.startsWith(ASSET_BLOB_PREFIX) && value.includes(needle))
      .map(([key]) => key.slice(ASSET_BLOB_PREFIX.length)),
  );
  return [...entries]
    .filter(([key, value]) => {
      if (!key.startsWith(ASSET_RECORD_PREFIX)) return false;
      const digest = (JSON.parse(value) as { digest?: string }).digest;
      return digest !== undefined && digests.has(digest);
    })
    .map(([key]) => key.slice(ASSET_RECORD_PREFIX.length));
}

function allSentinels(...chats: Sentinels[]): [name: string, value: string][] {
  return chats.flatMap((sentinels) => Object.entries(sentinels));
}

describe('contexts.delete purges every content-bearing feature of a chat (COR-1934)', () => {
  afterAll(disposeWorlds);

  const secretKeys = (entries: Map<string, string>) =>
    [...entries.keys()].filter((key) => key.startsWith('bureau-secret-answer:v1:'));

  async function populate() {
    const world = await openWorld();
    const doomed: Chat[] = [
      await useEveryFeature(world, 'approval', 'DoomedA'),
      await useEveryFeature(world, 'question', 'DoomedQ'),
    ];
    // A file of a doomed chat that a kept chat sends again by its route: the kept chat holds it too.
    const sharedAssetId = assetIdsHolding(
      await scan(world.fixture),
      doomed[0]!.sentinels['fileBytes']!,
    )[0]!;
    doomed.push(await useFailingChat(world, 'DoomedF'));
    const kept = [
      await useEveryFeature(world, 'approval', 'KeptA', { kept: true, sharedAssetId }),
      await useEveryFeature(world, 'question', 'KeptQ', { kept: true }),
      await useFailingChat(world, 'KeptF', { kept: true }),
    ];
    // Every run's events were delivered to the hook, and the failed runs were notified.
    await deliveriesSettledFor(
      world,
      [...doomed, ...kept].flatMap((chat) => chat.ids.runIds),
    );

    const before = await scan(world.fixture);
    // The test chats really used every feature: each sentinel is stored, for every chat.
    const unstored = allSentinels(...[...doomed, ...kept].map((chat) => chat.sentinels))
      .filter(([, value]) => holding(before, value).length === 0)
      .map(([name, value]) => `${name}:${value}`);
    expect(unstored).toEqual([]);

    // Every `purged` family was populated before the delete: a family the chat never exercised
    // proves nothing about the purge, however clean it looks afterwards.
    expect(purgedFamilyFindings(before)).toEqual([]);
    for (const prefix of ['sig:', 'sigseq:'] as const) {
      const keys = [...before.keys()].filter((key) => key.startsWith(prefix));
      expect(
        keys.some((key) =>
          doomed.some((chat) => chat.ids.runIds.some((runId) => key.includes(runId))),
        ),
      ).toBe(true);
      expect(
        keys.some((key) =>
          kept.some((chat) => chat.ids.runIds.some((runId) => key.includes(runId))),
        ),
      ).toBe(true);
    }

    // Every chat's final answer was remembered, under its agent.
    expect(
      allSentinels(
        ...[...doomed, ...kept]
          .filter((chat) => chat.sentinels['answer'] !== undefined)
          .map((chat) => ({ answer: chat.sentinels['answer']! })),
      )
        .filter(
          ([, value]) =>
            !holding(before, value).some((key) => key.startsWith(MEMORY_RECORD_PREFIX)),
        )
        .map(([, value]) => value),
    ).toEqual([]);
    // The shared file is held by its own chat and by the kept chat that sent it again.
    expect(assetIdsHolding(before, doomed[0]!.sentinels['fileBytes']!)).toEqual([sharedAssetId]);

    // The sealed answers of the two question chats are stored, one record each, and the plaintext
    // of neither is anywhere.
    expect(secretKeys(before)).toHaveLength(2);
    expect(holding(before, secretOf('DoomedQ'))).toEqual([]);
    expect(holding(before, secretOf('KeptQ'))).toEqual([]);

    // The file only the second doomed chat held: its record is all that remains of it afterwards.
    const [unsharedAssetId] = assetIdsHolding(before, doomed[1]!.sentinels['fileBytes']!);
    expect(unsharedAssetId).toBeDefined();

    return { world, doomed, kept, before, sharedAssetId };
  }

  // The first case to run pays for the real sends and checks every precondition. The snapshot
  // is independent of the live store, so the population check also works after deletion.
  let populated: ReturnType<typeof populate> | undefined;
  const populatedWorld = () => (populated ??= populate());

  it('populates every content-bearing feature across six distinct chats', async () => {
    const { doomed, kept } = await populatedWorld();
    expect(new Set([...doomed, ...kept].map((chat) => chat.ids.contextId)).size).toBe(6);
  });

  it('leaves none of the deleted chats’ sentinels anywhere in the store, and every one of another chat’s', async () => {
    const { world, doomed, kept, before, sharedAssetId } = await populatedWorld();

    for (const chat of doomed) await world.bureau.contexts.delete(chat.task.contextId);
    await world.bureau.maintain();

    // The bytes of a file nothing holds any more go with their asset's record, at the next collection.
    await world.bureau.assets!.collectGarbage().result();
    const after = await scan(world.fixture);
    const surviving = Object.fromEntries(
      allSentinels(...doomed.map((chat) => chat.sentinels))
        // The one file a kept chat also holds stays, with its bytes, as the kept chat's own.
        .filter(
          ([name, value]) => name !== 'fileBytes' || value !== doomed[0]!.sentinels['fileBytes'],
        )
        // The chat's first message is its title, which the deletion's own audit entry keeps
        // (COR-2018, an owner decision): it may be held there, and nowhere else.
        .filter(([name, value]) => name !== 'a2aMessage' || !heldOnlyAsDeletionTitle(after, value))
        .map(([name, value]) => [`${name}:${value}`, familiesHolding(after, value)] as const)
        .filter(([, families]) => families.length > 0),
    );
    expect(surviving).toEqual({});
    // Every family is classified, and a purged family names none of the deleted chats.
    expect(
      classificationFindings(
        after,
        doomed.map((chat) => chat.ids),
      ),
    ).toEqual([]);
    for (const prefix of ['sig:', 'sigseq:'] as const) {
      const doomedKeys = [...after.keys()].filter(
        (key) =>
          key.startsWith(prefix) &&
          doomed.some((chat) => chat.ids.runIds.some((runId) => key.includes(runId))),
      );
      expect(doomedKeys).toEqual([]);
      const keptKeysBefore = [...before.keys()].filter(
        (key) =>
          key.startsWith(prefix) &&
          kept.some((chat) => chat.ids.runIds.some((runId) => key.includes(runId))),
      );
      expect(keptKeysBefore.filter((key) => !after.has(key))).toEqual([]);
    }
    expect(secretKeys(after)).toHaveLength(1);
    // The kept chats’ answers are still remembered, and the file two chats held is still there.
    expect(
      kept
        .map((chat) => chat.sentinels['answer'])
        .filter((value): value is string => value !== undefined)
        .filter(
          (value) => !holding(after, value).some((key) => key.startsWith(MEMORY_RECORD_PREFIX)),
        ),
    ).toEqual([]);
    expect(assetIdsHolding(after, doomed[0]!.sentinels['fileBytes']!)).toEqual([sharedAssetId]);
    expect(JSON.parse(after.get(`${ASSET_RECORD_PREFIX}${sharedAssetId}`)!).state).toBe(
      'available',
    );
    const lost = allSentinels(...kept.map((chat) => chat.sentinels))
      .filter(([, value]) => holding(after, value).length === 0)
      .map(([name, value]) => `${name}:${value}`);
    expect(lost).toEqual([]);
  });
});

describe('what a chat delete leaves to others (COR-1934)', () => {
  afterEach(disposeWorlds);

  it('never deletes an asset another principal owns that the chat only read', async () => {
    const world = await openWorld();
    const assets = world.bureau.assets!;
    const BOB = { id: 'api-key:bob', privileged: true } as const;
    // Bob's file, readable by Alice, and held by nothing of Bob's own.
    const admission = await assets.admit(
      { source: { kind: 'inline', bytes: fileBytes('BOBSFILE') }, readers: [ALICE] },
      BOB,
    );
    const admitted = await admission.work.result();
    expect(admitted.outcome).toBe('completed');
    world.plan.current = sentinelsOf('Reader', 'question');
    const task = await a2aSend(world, 'asker', 'hello', {
      parts: [
        { text: 'hello' },
        {
          url: `http://localhost/assets/${admission.assetId}/content`,
          mediaType: 'image/png',
          filename: 'bobs.png',
        },
      ],
    });
    const claimed = async () => {
      const descriptor = await assets.inspect(admission.assetId, BOB, { projection: 'privileged' });
      return (
        descriptor.projection === 'privileged' &&
        descriptor.retention.references.some((reference) =>
          reference.holderId.startsWith('session-row:'),
        )
      );
    };
    await waitForCondition(claimed, 'the chat never claimed the file it read');

    const report = await world.bureau.contexts.delete(task.contextId);
    expect(report.deleted).toBe(true);
    await world.bureau.maintain();
    await assets.collectGarbage().result();

    // The chat's claim is released and the file is Bob's: it stays, bytes included.
    const descriptor = await assets.inspect(admission.assetId, BOB);
    expect(descriptor.state).toBe('available');
    expect(assetIdsHolding(await scan(world.fixture), 'BOBSFILE')).toEqual([admission.assetId]);
  });

  it('forgets a chat’s memories although its task records are gone, since the chat names its owner and agent', async () => {
    const world = await openWorld();
    const chat = await useEveryFeature(world, 'approval', 'Orphaned');
    // Task retention shorter than memory's: nothing left to say whose memory the runs wrote.
    const registry = world.bureau.internals.kv!;
    for (const key of await registry.list('bureau-task:v1:')) await registry.delete(key);
    const before = await scan(world.fixture);
    expect(
      holding(before, chat.sentinels['answer']!).some((key) =>
        key.startsWith(MEMORY_RECORD_PREFIX),
      ),
    ).toBe(true);

    await world.bureau.contexts.delete(chat.task.contextId);
    await world.bureau.maintain();

    const after = await scan(world.fixture);
    expect(
      holding(after, chat.sentinels['answer']!).filter((key) =>
        key.startsWith(MEMORY_RECORD_PREFIX),
      ),
    ).toEqual([]);
  });
});

describe('the hook deliveries and owner notifications of a deleted chat (COR-1953)', () => {
  afterEach(disposeWorlds);

  it('cancels a delivery still to be sent, so the deleted chat’s events are not delivered afterwards', async () => {
    // Every request is refused, so each delivery waits for its retry: pending, with an attempt made.
    const backoff = createManualSleep();
    const world = await openWorld({
      script: () => new Response('unavailable', { status: 503 }),
      sleep: backoff.sleep,
    });
    try {
      const chat = await useFailingChat(world, 'Pending');
      let attempts = 0;
      await waitForCondition(async () => {
        const deliveries = await world.bureau.hooks!.deliveries(world.hookId);
        attempts = world.receiver.calls.length;
        return (
          deliveries.length > 0 &&
          deliveries.every(
            (delivery) => delivery.status === 'pending' && delivery.attempts.length === 1,
          )
        );
      }, 'the deliveries never waited for their retry');
      const pendingIndex = () =>
        world.bureau.internals.kv!.list('bureau-hook-delivery-pending:v1:');
      expect(await pendingIndex()).not.toEqual([]);

      await world.bureau.contexts.delete(chat.task.contextId);
      await world.bureau.maintain();

      expect(await world.bureau.hooks!.deliveries(world.hookId)).toEqual([]);
      expect(await pendingIndex()).toEqual([]);

      // The retries that were waiting find nothing to send.
      backoff.release();
      await quietFor(100);
      expect(world.receiver.calls).toHaveLength(attempts);
    } finally {
      backoff.release();
    }
  });

  it('leaves the deliveries of another chat’s events, and a delivery that names no run', async () => {
    const world = await openWorld();
    const doomed = await useFailingChat(world, 'DoomedD');
    const kept = await useFailingChat(world, 'KeptD', { kept: true });
    await deliveriesSettledFor(world, [...doomed.ids.runIds, ...kept.ids.runIds]);
    const test = (await world.bureau.hooks!.test(world.hookId))!;
    const namesRun = async (runId: string) => {
      const all = await world.bureau.hooks!.deliveries(world.hookId);
      return all.filter((delivery) => delivery.request?.body.includes(runId) === true);
    };
    expect(await namesRun(kept.ids.runIds[0]!)).not.toEqual([]);

    await world.bureau.contexts.delete(doomed.task.contextId);
    await world.bureau.maintain();

    expect(await namesRun(doomed.ids.runIds[0]!)).toEqual([]);
    expect(await namesRun(kept.ids.runIds[0]!)).not.toEqual([]);
    const deliveries = await world.bureau.hooks!.deliveries(world.hookId);
    expect(deliveries.map((delivery) => delivery.id)).toContain(test.id);
  });

  it('removes the failure notification and its outbox entry, for every owner, and keeps another chat’s', async () => {
    const world = await openWorld();
    const doomed = await useFailingChat(world, 'DoomedN');
    const kept = await useFailingChat(world, 'KeptN', { kept: true });
    // A notification of the same run for another owner, and one that names no run.
    const runId = doomed.ids.runIds[0]!;
    await world.bureau.notifications.create({
      owner: OPERATOR,
      kind: 'run.failed',
      title: 'copy',
      subject: { runId },
    });
    await world.bureau.notifications.create({ owner: ALICE, kind: 'note', title: 'unrelated' });
    const kv = world.bureau.internals.kv!;
    // A settlement that raced the purge left its outbox entry.
    await kv.set(notificationOutboxKey(runId), '1');

    await world.bureau.contexts.delete(doomed.task.contextId);
    await world.bureau.maintain();

    const alice = await world.bureau.notifications.list({ owner: ALICE });
    expect(alice.notifications.map((entry) => entry.title).toSorted()).toEqual([
      'breaker-kept failed',
      'unrelated',
    ]);
    const operator = await world.bureau.notifications.list({ owner: OPERATOR });
    expect(operator.notifications).toEqual([]);
    expect(await kv.list('bureau-notification:v1:o:')).toEqual([]);
    expect(
      holding(await scan(world.fixture), runId).filter((key) =>
        key.startsWith('bureau-notification'),
      ),
    ).toEqual([]);
    expect(kept.ids.runIds).toHaveLength(1);
  });

  it('writes no run text when a notification is repaired after the delete', async () => {
    const world = await openWorld();
    const chat = await useFailingChat(world, 'Repaired');
    const runId = chat.ids.runIds[0]!;
    await world.bureau.contexts.delete(chat.task.contextId);
    await world.bureau.maintain();
    expect(holding(await scan(world.fixture), chat.sentinels['failureMessage']!)).toEqual([]);

    // A settlement that raced the purge left its outbox entry, and the Bureau restarts: its boot
    // repair builds the notification from the task record, whose failure text the purge dropped.
    await world.bureau.internals.kv!.set(notificationOutboxKey(runId), '1');
    await world.bureau.dispose();
    await world.fixture.reopen();
    const restarted = await openWorld({ restartOf: world.fixture });
    await waitForCondition(async () => {
      const { notifications } = await restarted.bureau.notifications.list({ owner: ALICE });
      return notifications.some((entry) => entry.subject?.runId === runId);
    }, 'the boot repair never wrote the notification');

    const page = await restarted.bureau.notifications.list({ owner: ALICE });
    const written = page.notifications.filter((entry) => entry.subject?.runId === runId);
    expect(written.map((entry) => entry.body)).toEqual([null]);
    expect(holding(await scan(restarted.fixture), chat.sentinels['failureMessage']!)).toEqual([]);
  });
});
