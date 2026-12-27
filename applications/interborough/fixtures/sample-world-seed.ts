/**
 * The sample world's seed driver (COR-2009, `tmp/design-review/decisions.md`): it fills a fresh
 * Interborough home by running the sample world's story on real hosts, so every record is written
 * the way the product writes it, at the time the story gives it. One offset clock
 * (`src/host/offset-runtime.ts`) carries the story: the driver sets it to each moment, then acts as a
 * person would (over HTTP, as the uncredentialed local caller, so the audit log says "You").
 *
 * The story is a list of sessions on one home. Each starts a host at its moment, acts, and stops it,
 * as a person's server is started and stopped over the days; the last, Monday Nov 2 from 9:00 AM,
 * is left running and handed back. Part A (this module's sessions) holds the chats, the reviews,
 * Tool runner's versions, the memories the Memory page lists and the audit entries they leave:
 *
 * - Oct 12, 20 and 27, and Oct 29 at 11:38 AM: Tool runner's Versions 1 to 4, saved by you.
 * - Oct 20 and 21: your two How-to memories for Tool runner.
 * - Oct 29, 11:04 AM: "Rename the billing tables", which the server stopped mid-reply at 11:05 AM,
 *   so the chat reads Ended with the reason `host-stopped` (written to the store, with no run).
 * - Nov 1, 4:12 PM: "Say hello" with Assistant, Done.
 * - Nov 2: the server starts at 9:00 AM; the release question is asked at 9:46 AM and waits; you ask
 *   to refund order 4472 at 10:30 AM in a chat of its own, Tool runner corrects its memory at 10:31
 *   AM, you approve at 10:33 AM and it is refunded; you ask to refund order 4471 at 10:42 AM in
 *   another chat, and Issue refund asks at 10:42:20 AM and waits; you remove the Anthropic key at
 *   10:45 AM. Each refund chat is titled by its own request.
 *
 * One record is written to a store directly rather than through a run: Tool runner's memory "by
 * phone" and its correction "by email, not by phone" (PageMemory). Bureau gives an agent no way to
 * write a fact outside its reply or to correct a memory, so the driver writes both into the host's
 * governed memory under the 10:30 AM refund run's own memory authority, correlated with that run
 * and chat; Bureau then audits the correction as it audits any (`memory.corrected`).
 *
 * @module sample-world-seed
 */

import { principalFromUnauthenticatedLocal } from '@lostgradient/backchannel';
import { openLocalBungalow, type RootLock } from '@lostgradient/bungalow';
import { ANONYMOUS_LOCAL_OWNER } from '@lostgradient/bureau';
import { createMemoryAuthority, type MemoryAuthority } from '@lostgradient/memory';
import {
  createAgentSession,
  SESSION_OWNER_METADATA_KEY,
  type RuntimeClock,
} from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import { setPluginsEnabled } from '~/src/host/demo-plugin-home.ts';
import { startHost, type Host, type HostOptions } from '~/src/host/host.ts';
import { createOffsetRuntime, type OffsetRuntime } from '~/src/host/offset-runtime.ts';
import type { ShowcasePacing } from '~/src/host/showcase-agents.ts';
import { SHOWCASE_MODELS, showcaseHostOptions } from '~/src/host/showcase.ts';
import { writeProviderHome } from '~/src/host/stub-provider.ts';
import { resetOwnedFixture, type FixtureOwnership } from './fixture-ownership.ts';
import { checksRecorded } from './sample-world-checks.ts';
import {
  missedRunsLogged,
  november1Afternoon,
  october21,
  october23,
  october24,
  october28,
  october29DailySummary,
  october29Morning,
  october30,
  SAMPLE_WORLD_HISTORY_TIMES,
  storageAlertFires,
  writeFinalWorkflowFiles,
} from './sample-world-history.ts';
import {
  bureauCall,
  central,
  pendingReviewOf,
  sendChatMessage,
  waitForIdle,
  type Director,
  type SessionContext,
} from './sample-world-host.ts';
import { createSampleWorldIdentifiers } from './sample-world-identifiers.ts';
import { SAMPLE_WORLD_THREADS } from './sample-world-records.ts';
import { storyDisplayClock } from './story-display-clock.ts';

/**
 * The moments of the story (Central time; daylight time ends Nov 1 at 2:00 AM, so October is UTC-5
 * and November UTC-6).
 */
export const SAMPLE_WORLD_TIMES = {
  toolRunnerVersion1: central('2026-10-12T10:00:00', '-05:00'),
  toolRunnerVersion2: central('2026-10-20T09:00:00', '-05:00'),
  neverShareEmails: central('2026-10-20T09:10:00', '-05:00'),
  lookUpBeforeAnswering: central('2026-10-21T09:00:00', '-05:00'),
  toolRunnerVersion3: central('2026-10-27T09:00:00', '-05:00'),
  billingAsked: central('2026-10-29T11:04:00', '-05:00'),
  billingStopped: central('2026-10-29T11:05:00', '-05:00'),
  toolRunnerVersion4: central('2026-10-29T11:38:00', '-05:00'),
  /** The nightly clean-up of Sunday, Nov 1, 3:00 AM, which Data and retention reports as the last one. */
  cleanedUp: central('2026-11-01T03:00:00', '-06:00'),
  sayHello: central('2026-11-01T16:12:00', '-06:00'),
  serverStarted: central('2026-11-02T09:00:00', '-06:00'),
  releaseAsked: central('2026-11-02T09:46:00', '-06:00'),
  refund4472Asked: central('2026-11-02T10:30:00', '-06:00'),
  phoneRemembered: central('2026-11-02T10:30:30', '-06:00'),
  memoryCorrected: central('2026-11-02T10:31:00', '-06:00'),
  refund4472Approved: central('2026-11-02T10:33:00', '-06:00'),
  refund4471Started: central('2026-11-02T10:42:00', '-06:00'),
  anthropicKeyRemoved: central('2026-11-02T10:45:00', '-06:00'),
} as const;

/** How long after its run starts Issue refund asks to refund order 4471 (10:42:00 to 10:42:20). */
export const REFUND_4471_ASK_DELAY_MILLISECONDS = 20_000;

/** How long the story's signed approval binding lasts: a day, so no suite or capture outlives it. */
export const SAMPLE_APPROVAL_BINDING_TTL_MILLISECONDS = 24 * 60 * 60_000;

/** How long Lookup order takes to find order 4471 (0.4s, as the chat's row says). */
export const LOOKUP_4471_MILLISECONDS = 400;

/** The chats of the sample world: each thread, the agent it is with, and what you write. */
export const SAMPLE_WORLD_CHATS = {
  billing: {
    threadId: SAMPLE_WORLD_THREADS.billing,
    agent: 'tool-runner',
    message: 'Rename the billing tables',
  },
  sayHello: { threadId: SAMPLE_WORLD_THREADS.sayHello, agent: 'assistant', message: 'Say hello' },
  release: {
    threadId: SAMPLE_WORLD_THREADS.release,
    agent: 'request-human-input',
    message: 'Ship the release notes fix.',
  },
  /**
   * The two refund requests, each its own chat titled by its request (rows 09p, 06d): 4471, asked at
   * 10:42 AM and still waiting on you, and 4472, asked at 10:30 AM and approved at 10:33 AM.
   */
  refund: {
    threadId: SAMPLE_WORLD_THREADS.refund,
    agent: 'tool-runner',
    message: 'Please refund order 4471, it arrived damaged.',
    /** Its title, as a generated title reads, which its Runs row and Started by say (rows 09p, 06d). */
    title: 'Refund order 4471',
  },
  refund4472: {
    threadId: SAMPLE_WORLD_THREADS.refund4472,
    agent: 'tool-runner',
    message: 'Please refund order 4472, $18.50.',
    title: 'Refund order 4472',
  },
  /** A readable chat the disabled Demo plugin's Release helper leaves behind (rows 39c, 39m). */
  releaseHelper: {
    threadId: 'sample-chat-release-helper-held',
    agent: 'demo:release-helper',
    message: 'Draft notes for 2.4',
  },
} as const;

/**
 * Tool runner's saved overrides, Version 1 to 4 (PageAgent's Versions list): created on Oct 12, its
 * Role rewritten on Oct 20, moved from Haiku 5.5 to Sonnet 5.5 on Oct 27, and on Oct 29 the $25
 * refund rule added with Issue refund, its switchable models, Medium effort and a 20-step limit.
 * Asks: Lookup order Never, Issue refund Always, Triage refunds On changes.
 */
export const TOOL_RUNNER_VERSIONS = [
  {
    instructions: 'You help customers with orders.',
    tools: ['lookup-order', 'triage-refunds'],
    approvals: { 'lookup-order': 'never', 'triage-refunds': 'on-changes' },
    model: 'anthropic/claude-haiku-5-5',
  },
  {
    instructions:
      'You help customers with orders. Look an order up with lookup-order before you answer anything about it.',
    tools: ['lookup-order', 'triage-refunds'],
    approvals: { 'lookup-order': 'never', 'triage-refunds': 'on-changes' },
    model: 'anthropic/claude-haiku-5-5',
  },
  {
    instructions:
      'You help customers with orders. Look an order up with lookup-order before you answer anything about it.',
    tools: ['lookup-order', 'triage-refunds'],
    approvals: { 'lookup-order': 'never', 'triage-refunds': 'on-changes' },
    model: 'anthropic/claude-sonnet-5-5',
  },
  {
    instructions: [
      'You help customers with orders. Look an order up with lookup-order before you answer anything about it.',
      '',
      'Every refund over $25 needs a person to approve it first.',
      '',
      '## Refund approvals',
      '',
      'Refunds of $25–$100 need **one approval**; anything above goes to a manager.',
      '',
      '| Amount | Who approves |',
      '| --- | --- |',
      '| Up to $25 | You |',
      '| $25–$100 | A person |',
      '| Over $100 | A manager |',
      '',
      'Ask for the approval with issue-refund:',
      '',
      '```json',
      '{ "tool": "issue-refund", "orderId": "4471", "amount": 42 }',
      '```',
    ].join('\n'),
    tools: ['lookup-order', 'issue-refund', 'triage-refunds'],
    approvals: {
      'lookup-order': 'never',
      'issue-refund': 'always',
      'triage-refunds': 'on-changes',
    },
    model: 'anthropic/claude-sonnet-5-5',
    models: ['anthropic/claude-haiku-5-5', 'anthropic/claude-opus-5-5'],
    effort: 'medium',
    limits: { steps: 20 },
  },
] as const;

/** The memories you gave Tool runner, both How-to. */
export const TOOL_RUNNER_HOW_TOS = {
  neverShareEmails: 'Never share customer emails in replies.',
  lookUpBeforeAnswering: 'To check an order, call lookup-order before answering.',
} as const;

/** The memory Tool runner corrects at 10:31 AM in the refund chat: what it said, and what it says. */
export const TOOL_RUNNER_CORRECTION = {
  original: 'Customers prefer refund updates by phone.',
  corrected: 'Customers prefer refund updates by email, not by phone.',
} as const;

/** The authorization revision the driver's direct memory writes are attributed under. */
const SEED_AUTHORIZATION_REVISION = 'interborough:sample-world-seed';

/**
 * What the Nov 2 host the seed leaves running is started with beside the showcase's own options:
 * the development entry's port, build directory, reload and restart, or the end-to-end host's port.
 * Its home is always the seed's, and its runtime and showcase options are the seed's to set.
 */
export type SampleWorldHostOptions = Omit<
  HostOptions,
  'runtime' | 'displayClock' | 'generateWorkflowId' | keyof ReturnType<typeof showcaseHostOptions>
>;

/** How {@link seedSampleWorld} leaves its host. */
export interface SampleWorldOptions {
  readonly ownership: FixtureOwnership;
  /** Options for the Nov 2 host the seed leaves running; the earlier hosts listen on a free port. */
  readonly host?: SampleWorldHostOptions;
  /**
   * Runs against the Nov 2 host just before the story removes the Anthropic key. From then on the
   * deployment's model catalog is empty, so a change that must name a catalog model (an agent file
   * `bureau.agents.definitions.create` writes) is made here.
   */
  readonly beforeProviderKeyRemoved?: (host: Host) => Promise<void>;
  /**
   * Told the name of each step of the story as it begins: a session's host starting, its work, its
   * host stopping, and the Nov 2 host's. A seed that never settles has then said which step it is
   * stuck on, and the e2e server prints each one as a startup phase (COR-2632).
   */
  readonly onStep?: (step: string) => void;
  /**
   * The real clock the story's offset clock runs forward on (`OffsetRuntime`): `Date.now` unless a
   * caller supplies one. A design-review capture supplies one that stands still, so a record's time
   * is the instant the story set and never that instant plus the milliseconds the seed took, which
   * made the Storage keys of two boots of one revision differ (COR-3148). With one, the times a chat
   * shows are read on a clock that stays still after the caller lets it run ({@link
   * storyDisplayClock}, COR-3319).
   */
  readonly realNow?: () => number;
}

/** What the seed made, by name, with the host it left running at Nov 2. */
export interface SampleWorld {
  /** The Nov 2 host, running on {@link SampleWorld.runtime}; the caller closes it. */
  readonly host: Host;
  /** The story's clock, left a little after 10:45 AM on Nov 2. */
  readonly runtime: OffsetRuntime;
  /** The run that asked to refund order 4472, and the one that waits to refund order 4471. */
  readonly runs: { readonly refund4472: string; readonly refund4471: string };
  /** The two reviews waiting on you: the 4471 refund and the release question. */
  readonly reviews: { readonly refund4471: string; readonly release: string };
  /** Tool runner's corrected memory, and the one it corrected. */
  readonly memories: { readonly corrected: string; readonly original: string };
}

/** Saves `overrides` as Tool runner's next version. */
async function saveToolRunnerVersion(
  host: Host,
  overrides: (typeof TOOL_RUNNER_VERSIONS)[number],
): Promise<void> {
  const current = await bureauCall<{ hash: string }>(host, 'bureau.agents.overrides.get', {
    id: 'tool-runner',
  });
  await bureauCall(host, 'bureau.agents.overrides.update', {
    id: 'tool-runner',
    expectedHash: current.hash,
    overrides,
  });
}

/** Gives Tool runner a How-to memory, from you. */
async function rememberHowTo(host: Host, content: string): Promise<void> {
  await bureauCall(host, 'bureau.memory.remember', {
    agentId: 'tool-runner',
    content,
    kind: 'how-to',
  });
}

/**
 * The memory authority of Tool runner's run `runId`, as the Bureau composes one for a run of the
 * local caller: Tool runner writes and corrects what it remembers under it.
 */
function runMemoryAuthority(host: Host, runId: string): MemoryAuthority {
  return createMemoryAuthority({
    principal: { kind: 'run', id: runId },
    tenantId: host.bureau.id,
    ownerId: ANONYMOUS_LOCAL_OWNER,
    purpose: 'conversation-memory',
    capabilities: ['memory:write', 'memory:get'],
    policyRevision: SEED_AUTHORIZATION_REVISION,
    projection: 'bureau',
  });
}

/** The same local-owner authority `bureau.memory.remember` gives a person's Fact. */
function operatorMemoryAuthority(host: Host): MemoryAuthority {
  return createMemoryAuthority({
    principal: { kind: 'user', id: ANONYMOUS_LOCAL_OWNER },
    tenantId: host.bureau.id,
    ownerId: ANONYMOUS_LOCAL_OWNER,
    purpose: 'bureau.memory',
    capabilities: ['memory:get', 'memory:write'],
    policyRevision: 'bureau.memory:1',
    projection: 'bureau',
  });
}

/**
 * Writes Tool runner's "by phone" memory from the 4472 refund run at 10:30:30 AM, then corrects it
 * from the same run at 10:31 AM, and answers both records' identifiers.
 */
async function correctToolRunnerMemory(
  host: Host,
  runtime: OffsetRuntime,
  runId: string,
): Promise<SampleWorld['memories']> {
  const memory = host.bureau.memory;
  if (memory === undefined) throw new Error('The host has no governed memory.');
  const authority = runMemoryAuthority(host, runId);
  // The run and the chat it was in: the 4472 refund's.
  const correlation = { runId, sessionId: SAMPLE_WORLD_CHATS.refund4472.threadId };
  const metadata = { sessionId: SAMPLE_WORLD_CHATS.refund4472.threadId };
  runtime.setTime(SAMPLE_WORLD_TIMES.phoneRemembered);
  const written = await memory.write(authority, TOOL_RUNNER_CORRECTION.original, {
    collection: 'tool-runner',
    source: 'model-tool',
    memoryClass: 'semantic',
    metadata,
    correlation,
  });
  if (written.recordId === undefined) {
    throw new Error(`Tool runner's memory was not written: ${written.status}.`);
  }
  runtime.setTime(SAMPLE_WORLD_TIMES.memoryCorrected);
  const corrected = await memory.forget(authority, {
    mode: 'supersession',
    locator: { id: written.recordId, collection: 'tool-runner' },
    successor: {
      content: TOOL_RUNNER_CORRECTION.corrected,
      collection: 'tool-runner',
      source: 'model-tool',
      memoryClass: 'semantic',
      metadata,
      correlation,
    },
  });
  const correctedId = corrected.write?.recordId;
  if (corrected.status !== 'applied' || correctedId === undefined) {
    throw new Error(`Tool runner's memory was not corrected: ${corrected.status}.`);
  }
  return { original: written.recordId, corrected: correctedId };
}

/** Writes the readable record that remains when Release helper's plugin is unavailable. */
async function writeReleaseHelperMemory(host: Host, runtime: OffsetRuntime): Promise<void> {
  const memory = host.bureau.memory;
  if (memory === undefined) throw new Error('The host has no governed memory.');
  const previousTime = runtime.clock.now();
  runtime.setTime(SAMPLE_WORLD_TIMES.lookUpBeforeAnswering);
  try {
    const written = await memory.write(
      operatorMemoryAuthority(host),
      'Release notes go out on Fridays.',
      {
        collection: 'demo:release-helper',
        source: 'operator',
        memoryClass: 'semantic',
      },
    );
    if (written.recordId === undefined) {
      throw new Error(`Release helper's memory was not written: ${written.status}.`);
    }
  } finally {
    runtime.setTime(previousTime);
  }
}

/** How long Assistant takes to say hello on Nov 1 (8 s). */
const SAY_HELLO_MILLISECONDS = 8000;

/**
 * How the driver paces the scripted agents and checks: the scene the director is playing first
 * (`sample-world-history.ts`), then the chats': Issue refund asks for order 4471 twenty seconds
 * after its run starts.
 */
function samplePacing({ runtime, director, displayClock }: Story): ShowcasePacing {
  return {
    ...(displayClock === undefined ? {} : { approvalNow: displayClock.now }),
    // The story leaves the 4471 refund waiting on you. Its approval's deadline is the binding's, five
    // minutes by default, and a browser suite or a capture outlasts that (COR-2280 draws it Expired).
    approvalBindingTtlMilliseconds: SAMPLE_APPROVAL_BINDING_TTL_MILLISECONDS,
    assistant: async (moment) => director.scene.assistant?.(moment),
    check: async (moment) => director.scene.check?.(moment),
    // The lookup's time is part of the twenty seconds before the ask, which stays at 10:42:20 AM.
    lookup: (moment) => {
      if (moment.orderId === '4471') runtime.advance(LOOKUP_4471_MILLISECONDS);
    },
    toolRunner: async (moment) => {
      await director.scene.toolRunner?.(moment);
      if (moment.step === 'refund-ask' && moment.orderId === '4471') {
        runtime.advance(REFUND_4471_ASK_DELAY_MILLISECONDS - LOOKUP_4471_MILLISECONDS);
      }
    },
  };
}

/** The story's home, clock and director, which every session of it shares. */
interface Story {
  readonly home: string;
  readonly runtime: OffsetRuntime;
  /** The id of a run started without one (COR-2952), derived from the step the story is on. */
  readonly generateWorkflowId: () => string;
  readonly director: Director;
  /** Told each step as it begins ({@link SampleWorldOptions.onStep}). */
  readonly onStep: (step: string) => void;
  readonly acquireLock: (root: string) => RootLock;
  readonly validateHome: () => Promise<void>;
  /**
   * Whether the story's real clock stands still ({@link SampleWorldOptions.realNow}). A host then
   * reads one instant for everything it stamps while it starts, so {@link startedFirst} orders them.
   */
  readonly clockStandsStill: boolean;
  /**
   * The clock of the times a chat shows, when {@link Story.clockStandsStill} ({@link
   * storyDisplayClock}); otherwise `undefined`, and the hosts read those on {@link Story.runtime}.
   */
  readonly displayClock: RuntimeClock | undefined;
}

/** How far ahead of the story a host's clocks read it, on a clock that stands still. */
const HOST_LEAD_MILLISECONDS = 1;

/**
 * `runtime` with its wall clock one millisecond ahead from the second read on. A host stamps its
 * `host.started` record with the first read of its start (`startBeganAt`) and what the start finds,
 * such as the schedule occurrences it missed, with later ones; on a clock that stands still all of
 * them read one instant, and Recent activity listed the start after what it found (COR-3148). On a
 * running clock the real time between the reads said which came first.
 */
function startedFirst(runtime: OffsetRuntime): OffsetRuntime {
  let read = false;
  const now = (): number => {
    const instant = runtime.clock.now();
    if (read) return instant + HOST_LEAD_MILLISECONDS;
    read = true;
    return instant;
  };
  return { ...runtime, clock: { now, nowISO: () => new Date(now()).toISOString() } };
}

/**
 * Starts a host on the story's home at `at` on the story's clock: on a free port, or, with
 * `options`, as they say (a port they leave out is the environment's).
 */
async function startAt(story: Story, at: number, options?: SampleWorldHostOptions): Promise<Host> {
  const { home, runtime, displayClock } = story;
  runtime.setTime(at);
  await story.validateHome();
  return startHost({
    ...(options ?? { port: 0 }),
    environment: { ...options?.environment, INTERBOROUGH_HOME: home },
    runtime: story.clockStandsStill ? startedFirst(runtime) : runtime,
    ...(displayClock === undefined ? {} : { displayClock }),
    generateWorkflowId: story.generateWorkflowId,
    openHome: async (openOptions) => {
      await story.validateHome();
      const bungalow = await openLocalBungalow({
        name: openOptions.name,
        root: home,
        acquireLock: story.acquireLock,
        ...(openOptions.secretProvider === undefined
          ? {}
          : { secretProvider: openOptions.secretProvider }),
        ...(openOptions.workspaceId === undefined ? {} : { workspaceId: openOptions.workspaceId }),
      });
      try {
        await story.validateHome();
      } catch (error) {
        bungalow.close();
        throw error;
      }
      return bungalow;
    },
    ...showcaseHostOptions(samplePacing(story)),
  });
}

/**
 * Runs one step of the story: the story is told `name` as it begins, so a seed that never settles
 * has said which step it was on, and a step that fails rejects with an error that names it.
 */
async function step<T>(story: Story, name: string, work: () => Promise<T>): Promise<T> {
  try {
    story.onStep(name);
    return await work();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The sample world's step "${name}" failed: ${reason}`, { cause: error });
  }
}

/** Runs `act` on a host started at `at`, then stops the host, each as a step of its own. */
async function session(
  story: Story,
  name: string,
  at: number,
  act: (context: SessionContext) => Promise<void>,
): Promise<void> {
  const host = await step(story, `${name}: starting its host`, () => startAt(story, at));
  const stop = async () => {
    try {
      await step(story, `${name}: stopping its host`, () => host.close());
    } catch (error) {
      try {
        await host.close();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `The sample world's session "${name}" could not stop.`,
          { cause: cleanupError },
        );
      }
      throw error;
    }
  };
  try {
    await step(story, name, () => act({ host, runtime: story.runtime, director: story.director }));
  } catch (error) {
    story.director.scene = {};
    try {
      await stop();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `The sample world's session "${name}" failed and could not stop.`,
        { cause: cleanupError },
      );
    }
    throw error;
  }
  story.director.scene = {};
  await stop();
}

/**
 * Oct 29, 11:04 AM: "Rename the billing tables" with Tool runner, which the server stopped at
 * 11:05 AM while Tool runner was still answering, so the chat ends with the reason `host-stopped`.
 * The chat is saved to the store directly, with the marker an aborted run leaves on its session
 * (`lastRunStatus` aborted, `lastRunEndReason` host-stopped), and no run: the Runs list counts
 * Canceled 1, the goal attempt's, as PageRuns draws it (owner decision, COR-2423, 2026-11-19).
 */
async function billingChatEndedByARestart({ host, runtime }: SessionContext): Promise<void> {
  const chat = SAMPLE_WORLD_CHATS.billing;
  const store = host.bureau.internals.sessionStore;
  if (store === undefined) throw new Error('The host has no session store.');
  runtime.setTime(SAMPLE_WORLD_TIMES.billingAsked);
  // The message is dated on the story's clock: the chat says it was asked Oct 29, 11:04 AM.
  const conversation = new Conversation(undefined, { now: () => runtime.clock.nowISO() });
  conversation.appendUserMessage(chat.message);
  const record = createAgentSession({
    id: chat.threadId,
    agentName: chat.agent,
    conversationHistory: conversation.current,
    metadata: {
      [SESSION_OWNER_METADATA_KEY]: ANONYMOUS_LOCAL_OWNER,
      lastRunStatus: 'aborted',
      lastRunEndReason: 'host-stopped',
    },
    runtime,
  });
  // Saved as it is asked and again as it stops: a display clock dates a chat by its first save, so
  // one save would say the chat began at 11:05 AM (COR-3319).
  await store.save(record);
  runtime.setTime(SAMPLE_WORLD_TIMES.billingStopped);
  await store.save({
    ...record,
    updatedAt: new Date(SAMPLE_WORLD_TIMES.billingStopped).toISOString(),
  });
}

/** Nov 1, 4:12 PM: "Say hello" with Assistant, which answers in 8 s. */
async function sayHelloChat({ host, runtime, director }: SessionContext): Promise<void> {
  const chat = SAMPLE_WORLD_CHATS.sayHello;
  director.scene = { assistant: () => runtime.advance(SAY_HELLO_MILLISECONDS) };
  await sendChatMessage(host, chat.agent, chat.threadId, chat.message);
  director.scene = {};
}

/**
 * The Demo plugin was disabled after this chat began, so Release helper still has one readable
 * chat even though it cannot start another. No task is invented while the plugin is unavailable.
 */
async function releaseHelperChatHeldByPlugin({ host, runtime }: SessionContext): Promise<void> {
  const chat = SAMPLE_WORLD_CHATS.releaseHelper;
  const store = host.bureau.internals.sessionStore;
  if (store === undefined) throw new Error('The host has no session store.');
  const conversation = new Conversation(undefined, { now: () => runtime.clock.nowISO() });
  conversation.appendUserMessage(chat.message);
  await store.save(
    createAgentSession({
      id: chat.threadId,
      agentName: chat.agent,
      conversationHistory: conversation.current,
      metadata: { [SESSION_OWNER_METADATA_KEY]: ANONYMOUS_LOCAL_OWNER },
      runs: [],
      runtime,
    }),
  );
}

/**
 * The chat the person tries things in and deletes on Nov 1 at 4:12 PM: its title, which is its
 * first message, and the twelve messages it held (six of yours, six of the agent's).
 */
export const SAMPLE_WORLD_SCRATCH_CHAT = {
  threadId: 'sample-chat-scratch-test',
  agent: 'assistant',
  title: 'Scratch test',
  messageCount: 12,
} as const;

/**
 * Nov 1, 4:12 PM, as Say hello starts: you delete "Scratch test", a chat of twelve messages,
 * the way the chat's menu does (`bureau.contexts.delete`, as the local caller), so the Bureau
 * writes the deletion's audit record itself, with the title and the message count the chat had.
 * The chat is saved to the store directly, as Tool runner's memory is, because twelve messages
 * through runs would add runs to the story that the Runs page and the metrics would count.
 */
async function scratchChatDeleted({ host }: SessionContext): Promise<void> {
  const chat = SAMPLE_WORLD_SCRATCH_CHAT;
  const store = host.bureau.internals.sessionStore;
  if (store === undefined) throw new Error('The host has no session store.');
  const conversation = new Conversation();
  for (let exchange = 1; exchange <= chat.messageCount / 2; exchange += 1) {
    conversation.appendUserMessage(exchange === 1 ? chat.title : `Try number ${String(exchange)}`);
    conversation.appendAssistantMessage(`Trying number ${String(exchange)}.`);
  }
  await store.save(
    createAgentSession({
      id: chat.threadId,
      agentName: chat.agent,
      conversationHistory: conversation.current,
      metadata: { [SESSION_OWNER_METADATA_KEY]: ANONYMOUS_LOCAL_OWNER },
      runs: [],
    }),
  );
  await bureauCall(host, 'bureau.contexts.delete', { contextId: chat.threadId });
  await host.bureau.maintain();
}

/**
 * The Nov 2 story on the host that started at 9:00 AM: the missed Daily summary runs it logs as it
 * starts, the storage alert at 9:05 AM, then
 * everything from 9:46 AM to 10:45 AM.
 */
/**
 * The notifications the person's own hooks wrote ("Tell me when triage finishes", "Tell me when a
 * schedule misses") are read and cleared by Nov 2, 10:45 AM, so the bell lists what needs them now
 * (design row 02w) and not every event their hooks announced since Oct 23.
 */
async function clearHookNotifications(host: Host): Promise<void> {
  const listed = await bureauCall<{ notifications: { id: string; kind: string }[] }>(
    host,
    'bureau.notifications.list',
    { limit: 100 },
  );
  const ids = listed.notifications
    .filter((notification) => notification.kind === 'hook')
    .map((notification) => notification.id);
  if (ids.length > 0) await bureauCall(host, 'bureau.notifications.dismiss', { ids });
}

/** Saves one setting through the Bureau, as the Settings page does, and fails the seed if it is refused. */
async function saveSetting(host: SessionContext['host'], key: string, value: unknown) {
  const { revision } = await host.bureau.settings.get();
  const saved = await host.bureau.settings.update({ [key]: value }, { expectedRevision: revision });
  if (saved.outcome !== 'applied') throw new Error(`Saving ${key} was refused: ${saved.message}`);
}

async function monday(
  context: SessionContext,
  beforeProviderKeyRemoved?: SampleWorldOptions['beforeProviderKeyRemoved'],
): Promise<Omit<SampleWorld, 'host' | 'runtime'>> {
  const { host, runtime } = context;
  await missedRunsLogged(context);
  storageAlertFires(context);
  const { release, refund, refund4472: refundEarlier } = SAMPLE_WORLD_CHATS;
  // Both chats read 9:46 AM and the lists put the release question first, so it is saved second: on
  // a clock that stands still the later save is the later chat (COR-3319). The time is set once for
  // both: setting it again between them would let a slow first save carry the later time.
  runtime.setTime(SAMPLE_WORLD_TIMES.releaseAsked);
  await releaseHelperChatHeldByPlugin(context);
  await sendChatMessage(host, release.agent, release.threadId, release.message);
  const releaseReview = await pendingReviewOf(host, release.threadId);

  // 10:30 AM: the 4472 refund, its own chat, approved at 10:33 AM.
  runtime.setTime(SAMPLE_WORLD_TIMES.refund4472Asked);
  await sendChatMessage(host, refundEarlier.agent, refundEarlier.threadId, refundEarlier.message);
  const refund4472 = await pendingReviewOf(host, refundEarlier.threadId);
  const memories = await correctToolRunnerMemory(host, runtime, refund4472.runId);
  await writeReleaseHelperMemory(host, runtime);

  // Decided in process, as you: the Bureau writes the refund's outcome into the chat and starts no
  // run, so the 4472 refund is one row on Runs (owner decision, COR-2423, 2026-11-19: All 19, Done
  // 15). `bureau.reviews.resolve` would also start the run that answers the outcome.
  runtime.setTime(SAMPLE_WORLD_TIMES.refund4472Approved);
  await host.bureau.reviews.resolve({
    id: refund4472.id,
    decision: 'approve',
    principal: ANONYMOUS_LOCAL_OWNER,
    reviewer: principalFromUnauthenticatedLocal(),
    round: refund4472.round ?? 0,
  });
  await waitForIdle(host, refundEarlier.threadId);
  await bureauCall(host, 'bureau.contexts.rename', {
    contextId: refundEarlier.threadId,
    title: refundEarlier.title,
  });

  // 10:42 AM: the 4471 refund, a chat of its own, which waits on you.
  runtime.setTime(SAMPLE_WORLD_TIMES.refund4471Started);
  await sendChatMessage(host, refund.agent, refund.threadId, refund.message);
  const refund4471 = await pendingReviewOf(host, refund.threadId);
  await bureauCall(host, 'bureau.contexts.rename', {
    contextId: refund.threadId,
    title: refund.title,
  });
  // The 4471 chat runs at Medium effort, which its details popover and composer say (ChatPage).
  await bureauCall(host, 'bureau.contexts.steer', {
    contextId: refund.threadId,
    commandId: `sample-world-effort-${refund.threadId}`,
    expectedRevision: 0,
    effort: 'medium',
  });

  runtime.setTime(SAMPLE_WORLD_TIMES.anthropicKeyRemoved);
  await beforeProviderKeyRemoved?.(host);
  const providerSnapshot = await host.providers.snapshot();
  const removed = await fetch(new URL('/host/providers/anthropic', host.url), {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      operationId: crypto.randomUUID(),
      expectedRevision: providerSnapshot.configurationRevision,
    }),
  });
  if (!removed.ok)
    throw new Error(`Removing the Anthropic key answered ${String(removed.status)}.`);
  await clearHookNotifications(host);

  // Settings › General holds one saved change that waits for a restart: the claim renew interval
  // at 15 seconds (board SettingsShell, "General, /settings", row 47f).
  await saveSetting(host, 'engine.workflowClaimRenewInterval', 15_000);
  // Settings › Models draws "Maximum per task" reading 10 while TypeSafe waits for its key (board
  // SettingsShell, "Models, /settings/models", row 48g); the Bureau's own default is 20.
  await saveSetting(host, 'decisions.maximumPerTask', 10);
  // Settings › Allowed models draws the caller's default effort as High (board PageSettingsSections,
  // "Allowed models, /settings/allowed-models", row 49e). The schema has no default for the policy,
  // so the sample world stores one: nothing denied, and the one local caller's effort.
  await saveSetting(host, 'modelPolicy', {
    policyRevision: 1,
    users: { 'anonymous:local': { defaultEffort: 'high' } },
  });

  return {
    runs: { refund4472: refund4472.runId, refund4471: refund4471.runId },
    reviews: { refund4471: refund4471.id, release: releaseReview.id },
    memories,
  };
}

/**
 * The plugins the sample world keeps off (decisions.md, "Owner answers during B01"): Demo, Ollama
 * and Voyage. Guardrails and Inspectors run; Anthropic, OpenAI, Gemini and TypeSafe are on but
 * need setup, since no key of theirs is saved once the Anthropic key is removed.
 */
export const SAMPLE_WORLD_DISABLED_PLUGINS = ['demo', 'ollama', 'voyage'] as const;

/**
 * Seeds the sample world into `home`, which it empties first so every seed starts the same, and
 * answers the Nov 2 host it leaves running at a little after 10:45 AM.
 */
export async function seedSampleWorld(
  home: string,
  options: SampleWorldOptions,
): Promise<SampleWorld> {
  const callerHost = options.host;
  const snapshot: SampleWorldOptions = {
    ...options,
    ownership: { ...options.ownership },
    ...(callerHost === undefined
      ? {}
      : {
          host: {
            ...callerHost,
            ...(callerHost.environment === undefined
              ? {}
              : { environment: { ...callerHost.environment } }),
            ...(callerHost.databaseKinds === undefined
              ? {}
              : { databaseKinds: { ...callerHost.databaseKinds } }),
            ...(callerHost.contentKinds === undefined
              ? {}
              : { contentKinds: { ...callerHost.contentKinds } }),
            ...(callerHost.developmentPlugins === undefined
              ? {}
              : { developmentPlugins: [...callerHost.developmentPlugins] }),
            ...(callerHost.settings === undefined
              ? {}
              : {
                  settings: { ...callerHost.settings, locked: { ...callerHost.settings.locked } },
                }),
          },
        }),
  };
  const lock = await resetOwnedFixture(home, snapshot.ownership);
  try {
    const world = await seedOwnedSampleWorld(home, snapshot, () => lock.validate());
    return {
      ...world,
      host: {
        ...world.host,
        close: async () => {
          try {
            await world.host.close();
            lock.release();
          } catch (error) {
            if (isHostTeardownError(error) && error.resourcesClosed) lock.release();
            throw error;
          }
        },
      },
    };
  } catch (error) {
    if (!unsafeHostTeardown(error)) lock.release();
    throw error;
  }
}

function unsafeHostTeardown(error: unknown): boolean {
  if (isHostTeardownError(error)) return !error.resourcesClosed;
  if (error instanceof AggregateError && error.errors.some(unsafeHostTeardown)) return true;
  return error instanceof Error && error.cause !== undefined && unsafeHostTeardown(error.cause);
}

function isHostTeardownError(
  error: unknown,
): error is AggregateError & { readonly resourcesClosed: boolean } {
  return (
    error instanceof AggregateError &&
    'resourcesClosed' in error &&
    typeof error.resourcesClosed === 'boolean'
  );
}

async function seedOwnedSampleWorld(
  home: string,
  options: SampleWorldOptions,
  validateHome: () => Promise<void>,
): Promise<SampleWorld> {
  const acquireLock = () => ({ release() {} });
  await validateHome();
  await writeProviderHome(home, SHOWCASE_MODELS, acquireLock);
  await validateHome();
  await setPluginsEnabled(
    home,
    Object.fromEntries(SAMPLE_WORLD_DISABLED_PLUGINS.map((name) => [name, false])),
    acquireLock,
  );
  // The ids the story's records carry come from the step it is on (COR-2952).
  let currentStep = 'seed';
  const sampleIdentifiers = createSampleWorldIdentifiers(() => currentStep);
  const storyRuntime = createOffsetRuntime(SAMPLE_WORLD_TIMES.toolRunnerVersion1, {
    ...(options.realNow === undefined ? {} : { realNow: options.realNow }),
    identifiers: sampleIdentifiers.identifiers,
  });
  const story: Story = {
    clockStandsStill: options.realNow !== undefined,
    home,
    runtime: storyRuntime,
    // A run's start is read on its host's runtime (`startedFirst`) and its steps on this clock, so
    // both read the story the same way ahead: else a step in the run's first instant came before it.
    displayClock:
      options.realNow === undefined
        ? undefined
        : storyDisplayClock({ lastSet: () => storyRuntime.lastSet() + HOST_LEAD_MILLISECONDS }),
    generateWorkflowId: sampleIdentifiers.generateWorkflowId,
    director: { scene: {} },
    onStep: (name) => {
      currentStep = name;
      options.onStep?.(name);
    },
    acquireLock,
    validateHome,
  };
  const { runtime } = story;
  const times = SAMPLE_WORLD_TIMES;
  const history = SAMPLE_WORLD_HISTORY_TIMES;
  const [version1, version2, version3, version4] = TOOL_RUNNER_VERSIONS;

  await session(story, 'Tool runner version 1', times.toolRunnerVersion1, async ({ host }) => {
    await saveToolRunnerVersion(host, version1);
    // The claim timing the host runs: renewed every 30 seconds within a 90-second claim. A restart
    // later in the story puts it in force, so on Monday only the 15-second interval it saves waits
    // (board SettingsShell: "Saved, waiting for a restart", and Revert goes back to 30 seconds).
    await saveSetting(host, 'engine.workflowClaimTtl', 90_000);
    await saveSetting(host, 'engine.workflowClaimRenewInterval', 30_000);
  });
  await session(story, 'Tool runner version 2', times.toolRunnerVersion2, async ({ host }) => {
    await saveToolRunnerVersion(host, version2);
    runtime.setTime(times.neverShareEmails);
    await rememberHowTo(host, TOOL_RUNNER_HOW_TOS.neverShareEmails);
  });
  await session(story, 'Oct 21', times.lookUpBeforeAnswering, async (context) => {
    await rememberHowTo(context.host, TOOL_RUNNER_HOW_TOS.lookUpBeforeAnswering);
    await october21(context);
  });
  await session(story, 'Oct 23', history.triageCreated - 60_000, october23);
  await session(story, 'Oct 24', history.triageSecondRun - 60_000, october24);
  await session(story, 'Tool runner version 3', times.toolRunnerVersion3, async ({ host }) =>
    saveToolRunnerVersion(host, version3),
  );
  await session(story, 'Oct 29 morning', history.releaseNotesVersion3 - 60_000, october29Morning);
  // The server was started a minute before the chat, so its start comes first in the audit log.
  await session(
    story,
    'Oct 29 billing chat',
    times.billingAsked - 60_000,
    billingChatEndedByARestart,
  );
  await session(story, 'Tool runner version 4', times.toolRunnerVersion4, async ({ host }) =>
    saveToolRunnerVersion(host, version4),
  );
  await session(story, 'Oct 30', history.sayHelloGoal - 60_000, october30);
  await session(story, 'Nov 1', times.sayHello, async (context) => {
    // The clean-up of that night ran at 3:00 AM, with this host's own clock, so its record is real.
    // The host that starts on Monday finds it older than the 3:00 AM it was off for, which Data and
    // retention words as "Skipped today while Interborough was off."
    runtime.setTime(times.cleanedUp);
    await context.host.cleanUp.cleanUpNow();
    runtime.setTime(times.sayHello);
    await scratchChatDeleted(context);
    await sayHelloChat(context);
    await november1Afternoon(context);
    // The guardrails, scorers and the flagged chat the Checks page lists, beside the goals' verdicts.
    await checksRecorded(context);
  });
  // Daily summary, on a clock set back to Oct 28 (`sample-world-history.ts` says why).
  await session(story, 'Oct 28 daily summary', history.dailySummaryCreated - 60_000, october28);
  await session(
    story,
    'Oct 29 daily summary',
    history.dailySummaryRan - 30_000,
    october29DailySummary,
  );
  await validateHome();
  await writeFinalWorkflowFiles(home);

  const host = await step(story, 'Nov 2: starting its host', () =>
    startAt(story, times.serverStarted, options.host),
  );
  try {
    const context = { host, runtime, director: story.director };
    const made = await step(story, 'Nov 2', () =>
      monday(context, options.beforeProviderKeyRemoved),
    );
    return { host, runtime, ...made };
  } catch (error) {
    try {
      await host.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'The sample world failed and its host could not stop.',
        { cause: cleanupError },
      );
    }
    throw error;
  }
}
