/**
 * A stand-in for the two services the Workflows area reads, for component tests: the engine's
 * catalog and runs (`weft.workflows.definitions.*`, `weft.schedules.list`, `weft.workflows.list`,
 * and the revision operations) and the Bureau's workflow files (`bureau.workflows.*`). It keeps
 * the files as a small world a test can change, and it answers writes the way the Bureau does: a
 * write names the hash it read, a file that changed since is `StaleRevision`, and every accepted
 * write gives the file a new hash. Every call is recorded, so a test can say what was sent.
 *
 * The real Bureau and engine are exercised end to end in the Playwright suite.
 */
import { HttpClient } from '@lostgradient/weft';

import {
  STUB_AGENT_DIRECTORY,
  STUB_WORKFLOW_DIRECTORY,
  StubFault,
  stubHostPaths,
  stubRemoteHostPaths,
  urlOf,
} from './bureau-stub.test-support.ts';
import { installFetchImplementation } from './live-source/fetch.test-support.ts';
import type { SavedWorkflowVersion, SignalResult, WorkflowRunCounts } from './workflow-files.ts';

export type Call = { readonly method: string; readonly params: Record<string, unknown> };

export { STUB_AGENT_DIRECTORY, STUB_WORKFLOW_DIRECTORY } from './bureau-stub.test-support.ts';

export type DefinitionFixture = {
  name: string;
  origin: 'code' | 'source';
  state: 'ready' | 'idle' | 'loading' | 'failed' | 'cancelled';
  lastFailureCategory: 'application' | 'timeout' | 'cancellation' | 'resource' | 'system' | null;
  revision: string | null;
  workflowVersion: string | null;
  description: string | null;
  tags: string[] | null;
  signals: string[] | null;
  updates: string[] | null;
  queries: string[] | null;
  contractHash: string | null;
  contract: Record<string, unknown> | null;
};

export type FileFixture = {
  id: string;
  state: 'ready' | 'invalid';
  owner: string;
  hash: string | null;
  /** The name a person reads, when the file gives one. Left out, the listing sends none. */
  title?: string | null;
  description: string | null;
  agent: string | null;
  paused: boolean;
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  version: string | null;
  trigger: Record<string, unknown> | null;
  /** The steps as written, for a file that loaded. Left out, the listing sends none. */
  steps?: Array<Record<string, unknown>> | null;
  /** What `bureau.workflows.list` counts for the file, or `null` for one the Bureau cannot use. */
  runs: WorkflowRunCounts | null;
  problem: {
    code: string;
    message: string;
    issues: { path: string; message: string }[] | null;
  } | null;
  text: string | null;
  schedule: { id: string; status: 'active' | 'paused'; nextFireAt: string | null } | null;
  /** What the file's plugin trigger is doing (COR-2171). Left out, the file sends none. */
  listener?: {
    state: 'listening' | 'waiting-for-secret' | 'failed' | 'stopped' | 'ready' | 'standby';
    since: string;
    code: 'start-failed' | 'configuration-refused' | null;
    lastFiredAt: string | null;
    retryAt: string | null;
  } | null;
};

export type ScheduleFixture = {
  id: string;
  workflowType: string;
  status: 'active' | 'paused' | 'cancelled';
  cronExpression?: string;
  intervalMs?: number;
  description?: string;
  overlap: string;
  backfill: boolean;
  revisionPolicy: string;
  /** The revision a `pinned` policy resolves to. */
  pinnedRevision?: string;
  /** How far a fire may be moved, in milliseconds. */
  jitterMs?: number;
  timeZone: string;
  /** How many times the schedule itself has changed: `1` when created, then one more per change. */
  revision: number;
  createdAt: number;
  updatedAt: number;
  missedFireCount: number;
  /** When the schedule last started a run, in milliseconds. */
  lastFireAt?: number;
  /** When the schedule last missed a fire, in milliseconds. */
  lastMissedFireAt?: number;
  skippedCount: number;
  nextFireAt: number | null;
  /** The fires a person asked to skip, set by the Bureau's skip and unskip, soonest first. */
  skippedOccurrences?: number[];
  /** Which skip each of those is, for the ones that have an identity. */
  skipIdentities?: { occurrence: number; identity: string }[];
  /** The run the schedule waits for, unless its overlap policy is `allow`. */
  currentWorkflowId?: string;
  queuedRuns: unknown[];
};

export type RunFixture = {
  id: string;
  type: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  origin?: Record<string, unknown> | null;
  steps?: { total: number; at: number | null } | null;
  awaitingSignal?: string | null;
  failure?: string | null;
};

export type RevisionFixture = {
  workflowVersion: string;
  firstRunAt: string;
  lastRunAt: string;
  document: {
    name: string;
    trigger: Record<string, unknown>;
    steps: Record<string, unknown>[];
    inputSchema?: Record<string, unknown> | null;
    outputSchema?: Record<string, unknown> | null;
  };
  /** Weft's verdict against the current revision; `null` (the default) when there is none. */
  compatibility?: { compatible: true } | { compatible: false; reasons: string[] } | null;
};

/** A saved file version as the Bureau's History operation answers it. */
export function savedVersionFixture(
  version: string,
  overrides: Partial<SavedWorkflowVersion> = {},
): SavedWorkflowVersion {
  return {
    version,
    current: true,
    savedAt: '2026-10-19T08:00:00.000Z',
    hash: `hash-${version}`,
    workflowVersion: `revision-${version}`,
    origin: 'write',
    actor: null,
    surface: null,
    title: null,
    description: null,
    trigger: { kind: 'manual' },
    steps: [],
    inputSchema: null,
    outputSchema: null,
    outputName: null,
    previousVersion: null,
    changes: [],
    compatibility: null,
    runs: null,
    ...overrides,
  };
}

export const DOCUMENT_TEXT = JSON.stringify(
  {
    name: 'digest',
    agent: 'writer',
    trigger: { kind: 'schedule', spec: '0 6 * * *' },
    steps: [
      { kind: 'activity', handler: 'agent', input: { agent: 'writer', message: 'Write it.' } },
      { kind: 'await-signal', signal: 'approve' },
    ],
  },
  null,
  2,
);

/** A workflow type that code registered, as `weft.workflows.definitions.get` shows it. */
export function codeDefinition(
  name: string,
  overrides: Partial<DefinitionFixture> = {},
): DefinitionFixture {
  return {
    name,
    origin: 'code',
    state: 'ready',
    lastFailureCategory: null,
    revision: 'revision-1',
    workflowVersion: '1.0.0',
    description: `The ${name} workflow.`,
    tags: [],
    signals: ['pause-it'],
    updates: [],
    queries: ['progress'],
    contractHash: 'contract-1',
    contract: {
      name,
      workflowVersion: '1.0.0',
      inputSchema: { type: 'object', properties: { orderId: { type: 'string' } } },
      outputSchema: { type: 'object', properties: { shipped: { type: 'boolean' } } },
    },
    ...overrides,
  };
}

/** A workflow type Weft loaded from a source, which is how it holds a Bureau file's document. */
export function sourceDefinition(
  name: string,
  overrides: Partial<DefinitionFixture> = {},
): DefinitionFixture {
  return codeDefinition(name, { origin: 'source', ...overrides });
}

/** A Bureau workflow file that loaded. */
export function readyFile(
  id: string,
  overrides: Partial<Omit<FileFixture, 'runs'>> & { runs?: Partial<WorkflowRunCounts> | null } = {},
): FileFixture {
  const { runs, ...fields } = overrides;
  return {
    id,
    state: 'ready',
    owner: 'anonymous:local',
    hash: 'hash-1',
    description: null,
    agent: 'writer',
    paused: false,
    inputSchema: null,
    outputSchema: null,
    version: 'version-1',
    trigger: { kind: 'schedule', spec: '0 6 * * *' },
    runs:
      runs === null
        ? null
        : {
            active: 0,
            current: null,
            last: null,
            last24Hours: 0,
            lastRunAt: null,
            total: runs?.last24Hours ?? 0,
            ...runs,
          },
    problem: null,
    text: DOCUMENT_TEXT.replace('"digest"', JSON.stringify(id)),
    schedule: { id: `bureau-workflow-schedule:${id}:1`, status: 'active', nextFireAt: null },
    ...fields,
  };
}

/** A Bureau workflow file the Bureau cannot use. */
export function invalidFile(id: string, overrides: Partial<FileFixture> = {}): FileFixture {
  return {
    id,
    state: 'invalid',
    owner: 'anonymous:local',
    hash: 'hash-bad',
    description: null,
    agent: null,
    paused: false,
    inputSchema: null,
    outputSchema: null,
    version: null,
    trigger: null,
    runs: null,
    problem: {
      code: 'invalid-document',
      message: 'The document is not a workflow.',
      issues: [{ path: 'trigger.spec', message: 'Not a schedule specification.' }],
    },
    text: '{ "name": "broken", "trigger": { "kind": "schedule", "spec": "never" }, "steps": [] }',
    schedule: null,
    ...overrides,
  };
}

export function scheduleFixture(
  id: string,
  workflowType: string,
  overrides: Partial<ScheduleFixture> = {},
): ScheduleFixture {
  return {
    id,
    workflowType,
    status: 'active',
    cronExpression: '*/5 * * * *',
    overlap: 'skip',
    backfill: false,
    revisionPolicy: 'active-at-fire',
    timeZone: 'UTC',
    revision: 1,
    createdAt: 1_760_000_000_000,
    updatedAt: 1_760_000_000_000,
    missedFireCount: 0,
    skippedCount: 0,
    nextFireAt: 1_760_000_300_000,
    queuedRuns: [],
    ...overrides,
  };
}

export function runFixture(
  id: string,
  type: string,
  overrides: Partial<RunFixture> = {},
): RunFixture {
  return {
    id,
    type,
    status: 'completed',
    createdAt: 1_760_000_000_000,
    updatedAt: 1_760_000_000_000,
    ...overrides,
  };
}

/** The faults the two services answer with. */
export const workflowFaults = {
  notFound: (what: string) => new StubFault('NotFound', 404, `No ${what}.`),
  stale: (currentRevision: string, expectedRevision = 'old') =>
    new StubFault('StaleRevision', 409, 'The workflow file changed on disk.', {
      currentRevision,
      expectedRevision,
    }),
  /** A schedule that changed since the caller read it: Weft's guard, answered as the Bureau does. */
  staleSchedule: (expectedRevision: number, currentRevision: number) =>
    new StubFault('StaleRevision', 409, 'The schedule changed since it was read.', {
      expectedRevision,
      currentRevision,
    }),
  /** A skip that named a run that is no longer the schedule's next one, as the Bureau answers it. */
  occurrenceNotNext: () =>
    new StubFault('Conflict', 409, 'The occurrence changed after it was read; read it again.', {
      reason: 'occurrence-not-next',
    }),
  /** An unskip that named a skip the run no longer has, as the Bureau answers it. */
  skipChanged: () =>
    new StubFault('Conflict', 409, 'The skip changed after it was read; read it again.', {
      reason: 'skip-changed',
    }),
  unprocessable: (message: string) =>
    new StubFault('Unprocessable', 422, message, { reason: 'invalid-document' }),
  unavailable: () => new StubFault('Unavailable', 503, 'The engine did not answer.'),
  /**
   * A chat a caller named that the Bureau does not hold for it: under a workspace the Bureau
   * answers a chat that is missing and one that is another owner's the same way, so a page that
   * makes up a chat's identifier is always refused.
   */
  sessionNotFound: () => new StubFault('NotFound', 404, 'No session.'),
  /** An agent apart from the chat its schedule continues, as the Bureau's update refuses it. */
  agentApartFromChat: () =>
    new StubFault(
      'InvalidParams',
      400,
      'The schedule would run another agent in a chat that belongs to the agent that began it. Start a new chat with the change, or keep the agent.',
    ),
  /** An identifier the Bureau will not take for a new file, as its create answers. */
  conflict: (reason: string) =>
    new StubFault('Conflict', 409, 'That identifier is already used.', { reason }),
  /** The Bureau replaced the file, and then the engine or the schedule could not follow. */
  applyFailed: () =>
    new StubFault('Unavailable', 503, 'The change was written but the engine did not apply it.', {
      reason: 'workflow-apply-failed',
    }),
  /**
   * An input that breaks the workflow's schema, as `bureau.workflows.start` refuses it: the issues
   * locate every failure, with each path rooted at the `input` that was sent.
   */
  invalidInput: (issues: ReadonlyArray<{ path: Array<string | number>; message: string }>) =>
    new StubFault('InvalidParams', 400, 'The input does not match the workflow’s schema.', {
      issues: issues.map((issue) => ({
        path: ['input', ...issue.path],
        message: issue.message,
        code: 'custom',
      })),
    }),
  /** A name the engine refuses before it looks, as a name with a dot in it. */
  invalidParams: () =>
    new StubFault('InvalidParams', 400, 'workflow name "foo.bar" contains a dot.', {}),
};

export type World = {
  definitions: DefinitionFixture[];
  files: FileFixture[];
  schedules: ScheduleFixture[];
  runs: RunFixture[];
  /** What `bureau.workflows.revisions` answers, by identifier: only the versions that have run. */
  revisions: Record<string, RevisionFixture[]>;
  savedVersions: Record<string, SavedWorkflowVersion[]>;
  /** What `weft.workflows.revisions.list` answers, by name: every installed version, run or not. */
  installedRevisions: Record<string, unknown[]>;
  /** The starts `bureau.workflows.start` accepted, in order. */
  startedRuns: Array<{ id: string; input: unknown }>;
  /** The starts the engine accepted through `weft.workflows.start`, in order: a code-defined type is started there. */
  engineStarts: Array<{ type: string; input: unknown }>;
  /** What `bureau.workflows.signal` answers. */
  signalAnswer: SignalResult;
  /** The directory `/host/paths` reports, or `null` for a host that does not say. */
  workflowDirectory: string | null;
  /** `remote` makes `/host/paths` answer as a host that keeps its state in Postgres and a bucket. */
  hostMode: 'local' | 'remote';
  /** Whether the host reports a model provider that can be called. */
  providerConnected: boolean;
  /** Makes the engine's schedule list answer with a refusal, as a server that cannot read them would. */
  failSchedules: boolean;
  /** The agent each Bureau schedule runs, by schedule id. A schedule that is not here is not a Bureau agent schedule. */
  scheduleAgents: Record<string, string>;
  /** The text each Bureau schedule sends its agent, by schedule id. */
  scheduleInputs: Record<string, string>;
  /** The Bureau schedules whose every fire continues one chat, by schedule id. */
  scheduleContinuing: string[];
  /** The fires each Bureau schedule missed, by schedule id, as `bureau.schedules.missed` lists them. */
  missedFires: Record<string, { occurrence: number; reason: 'late' | 'dst-gap'; count: number }[]>;
  /** What `bureau.agents.list` answers. */
  agents: Array<Record<string, unknown>>;
  /** The chats `bureau.contexts.list` answers with, as the Bureau's `chat` sessions. */
  contexts: Array<Record<string, unknown>>;
  /** Makes `bureau.contexts.list` answer with a fault, as a Bureau that is down would. */
  failContexts: boolean;
  /** Makes `bureau.schedules.list` answer with a fault, as a Bureau that is down would. */
  failBureauSchedules: boolean;
  /** Makes `bureau.workflows.list` answer with a fault, as a Bureau that is down would. */
  failBureauFiles: boolean;
  /**
   * The plugin code workflows `bureau.workflows.list` lists after the files, each with `kind: 'code'`,
   * and `bureau.workflows.catalog` lists with the JSON Schema of the `input` each declares (`null`
   * when none).
   */
  codeWorkflows: Array<{
    id: string;
    name: string;
    title: string;
    plugin: string;
    version: string;
    inputSchema?: Record<string, unknown> | null;
  }>;
  /**
   * The activities `bureau.workflows.catalog` lists, with the title and input schema a step's card is
   * drawn from. Empty by default: a host that serves no such operation is a host with no plugin activity.
   */
  activities: Array<{
    id: string;
    title: string | null;
    description: string | null;
    inputSchema: Record<string, unknown> | null;
  }>;
  /** What `bureau.health.attention` lists: the problems that need a person, such as `no-provider` and `missed-runs`. */
  attention: Array<Record<string, unknown>>;
  /** Why a Bureau schedule will not start, by schedule id, and the status the Bureau reads it as then. */
  scheduleBlockers: Record<
    string,
    | { workflow: string; message: string; status: 'active' | 'paused' }
    /** The schedule's chat is what stops it; the schedule goes on once an update gives it another. */
    | { chat: string; status: 'active' | 'paused' }
  >;
  /** The steps of the newest saved version of a workflow's file, by identifier, as `bureau.workflows.history` lists them. */
  savedSteps: Record<string, Array<Record<string, unknown>>>;
  /** The model each code agent names, by identifier (`provider/model`), or `null` for a scripted one. */
  agentModels: Record<string, string | null>;
  /**
   * What `bureau.workflows.impact` answers, by identifier. A workflow that is not here answers that
   * saving makes no new version.
   */
  impacts: Record<string, Record<string, unknown>>;
  /**
   * The cap on runs at once the host booted with (`engine.maxConcurrentRuns`), as
   * `bureau.settings.get` reports it in `running`, or `null` for settings that set nothing.
   */
  maxConcurrentRuns: number | null;
  /**
   * The plugins `/host/plugins` reports, each with the title a person knows it by, or `null` for a
   * host that does not answer (a page then says a plugin's identifier where it must).
   */
  hostPlugins: Array<{ name: string; title: string }> | null;
};

export function emptyWorld(overrides: Partial<World> = {}): World {
  return {
    definitions: [],
    files: [],
    schedules: [],
    runs: [],
    revisions: {},
    savedVersions: {},
    installedRevisions: {},
    startedRuns: [],
    engineStarts: [],
    signalAnswer: { started: [], delivered: [], rejected: [] },
    workflowDirectory: STUB_WORKFLOW_DIRECTORY,
    hostMode: 'local',
    providerConnected: true,
    failSchedules: false,
    scheduleAgents: {},
    scheduleInputs: {},
    scheduleContinuing: [],
    missedFires: {},
    agents: [],
    contexts: [],
    failContexts: false,
    failBureauSchedules: false,
    failBureauFiles: false,
    codeWorkflows: [],
    activities: [],
    attention: [],
    scheduleBlockers: {},
    savedSteps: {},
    agentModels: {},
    impacts: {},
    maxConcurrentRuns: null,
    hostPlugins: null,
    ...overrides,
  };
}

export type WorkflowStub = {
  readonly world: World;
  readonly calls: Call[];
  callsTo(method: string): Call[];
  /** Makes one operation answer with `handler` from now on, such as to fail it. */
  on(method: string, handler: (params: Record<string, unknown>) => unknown): void;
  /** The files as they stand now. */
  file(id: string): FileFixture | undefined;
  client: HttpClient;
  restore(): void;
};

/** A schedule's blocker as the Bureau serves it. */
function blockerView(
  blocker: World['scheduleBlockers'][string] | undefined,
): Record<string, string> | null {
  if (blocker === undefined) return null;
  return 'chat' in blocker
    ? { kind: blocker.chat }
    : { kind: 'workflow-cannot-load', workflow: blocker.workflow, message: blocker.message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

let counter = 0;

/** Installs the stand-in over `fetch`, and returns a client that talks to it. */
export function installWorkflowWorld(world: World = emptyWorld()): WorkflowStub {
  const calls: Call[] = [];
  const overrides = new Map<string, (params: Record<string, unknown>) => unknown>();

  const find = (id: unknown) => world.files.find((file) => file.id === id);
  const listing = (file: FileFixture) => {
    const { text: _text, schedule: _schedule, ...rest } = file;
    return rest;
  };
  const rehash = (file: FileFixture): string => {
    counter += 1;
    file.hash = `hash-${String(counter + 1)}`;
    return file.hash;
  };
  const guarded = (params: Record<string, unknown>): FileFixture => {
    const file = find(params['id']);
    if (file === undefined) throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
    if (file.hash !== params['expectedHash']) {
      throw workflowFaults.stale(file.hash ?? '', String(params['expectedHash']));
    }
    return file;
  };
  const written = (file: FileFixture) => ({ id: file.id, hash: file.hash });

  /** The engine counts every change to a schedule: a revision, and a new `updatedAt`. */
  const touch = (schedule: ScheduleFixture): void => {
    schedule.revision += 1;
    schedule.updatedAt += 1;
  };
  const changeSchedulesOf = (workflowType: string, status: 'active' | 'paused'): void => {
    for (const schedule of world.schedules) {
      if (schedule.workflowType === workflowType && schedule.status !== status) {
        schedule.status = status;
        touch(schedule);
      }
    }
  };
  const findSchedule = (id: unknown) => world.schedules.find((schedule) => schedule.id === id);
  const iso = (milliseconds: number | null) =>
    milliseconds === null ? null : new Date(milliseconds).toISOString();
  /**
   * Whether a schedule is a workflow file's own, which the Bureau decides by the schedule's id and
   * never by its type: `bureau-workflow-schedule:<file>:<generation>`. A schedule the engine made
   * for a file's type has some other id, and is the engine's.
   */
  const isFileSchedule = (schedule: ScheduleFixture) =>
    world.files.some((file) => schedule.id.startsWith(`bureau-workflow-schedule:${file.id}:`));
  /** Whether the Bureau shows this schedule: it runs an agent, or it is a workflow file's. */
  const bureauKnows = (schedule: ScheduleFixture) =>
    schedule.id in world.scheduleAgents || isFileSchedule(schedule);
  const bureauView = (schedule: ScheduleFixture) => ({
    id: schedule.id,
    owner: 'anonymous:local',
    agentName: world.scheduleAgents[schedule.id] ?? null,
    target:
      world.scheduleAgents[schedule.id] === undefined
        ? { kind: 'workflow', workflowType: schedule.workflowType }
        : { kind: 'agent', agentName: world.scheduleAgents[schedule.id] },
    inputPreview: world.scheduleInputs[schedule.id] ?? null,
    continuesChat: world.scheduleContinuing.includes(schedule.id),
    workflowType: schedule.workflowType,
    description: schedule.description ?? null,
    cronExpression: schedule.cronExpression ?? null,
    intervalMs: schedule.intervalMs ?? null,
    timeZone: schedule.timeZone,
    status: world.scheduleBlockers[schedule.id]?.status ?? schedule.status,
    overlap: schedule.overlap,
    revision: schedule.revision,
    nextFireAt: iso(schedule.nextFireAt),
    skippedOccurrences: (schedule.skippedOccurrences ?? []).map((at) => iso(at)),
    skipIdentities: (schedule.skipIdentities ?? []).map(({ occurrence, identity }) => ({
      occurrence: iso(occurrence),
      identity,
    })),
    lastFireAt: iso(schedule.lastFireAt ?? null),
    missedFireCount: schedule.missedFireCount,
    skippedCount: schedule.skippedCount,
    createdAt: iso(schedule.createdAt),
    updatedAt: iso(schedule.updatedAt),
    blocker: blockerView(world.scheduleBlockers[schedule.id]),
  });
  const receipt = (schedule: ScheduleFixture) => ({
    id: schedule.id,
    status: schedule.status,
    revision: schedule.revision,
  });
  /** A Bureau schedule write: the schedule must be a Bureau agent schedule, and a revision it names must be current. */
  const bureauGuarded = (params: Record<string, unknown>): ScheduleFixture => {
    const schedule = findSchedule(params['scheduleId']);
    if (schedule === undefined || !(schedule.id in world.scheduleAgents)) {
      throw workflowFaults.notFound(`schedule ${String(params['scheduleId'])}`);
    }
    const expected = params['expectedRevision'];
    if (typeof expected === 'number' && expected !== schedule.revision) {
      throw workflowFaults.staleSchedule(expected, schedule.revision);
    }
    return schedule;
  };

  function savedVersionsOf(id: string): SavedWorkflowVersion[] | undefined {
    if (Object.hasOwn(world.savedVersions, id)) return world.savedVersions[id];
    if (Object.hasOwn(world.savedSteps, id)) {
      return [savedVersionFixture('1.0.0', { current: false, steps: world.savedSteps[id] ?? [] })];
    }
    if (Object.hasOwn(world.revisions, id)) {
      return world.revisions[id]?.map((revision, index, revisions) =>
        savedVersionFixture(`1.${String(revisions.length - 1 - index)}.0`, {
          current: index === 0,
          workflowVersion: revision.workflowVersion,
          savedAt: revision.firstRunAt,
          trigger: revision.document.trigger,
          steps: revision.document.steps,
          compatibility:
            revision.compatibility == null
              ? null
              : revision.compatibility.compatible
                ? 'compatible'
                : 'breaking',
          runs: { count: 1, firstRunAt: revision.firstRunAt, lastRunAt: revision.lastRunAt },
        }),
      );
    }
    return find(id) === undefined ? undefined : [];
  }

  const bureauHandlers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bureau.agents.list': () => ({ agents: world.agents }),
    'bureau.health.attention': () => ({
      items: world.attention,
      count: world.attention.length,
      checks: [],
    }),
    'bureau.workflows.history': (params) => {
      const versions = savedVersionsOf(String(params['id']));
      if (versions === undefined) throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      return { revisions: versions };
    },
    'bureau.agents.definitions.get': (params) => {
      const id = String(params['id']);
      if (!(id in world.agentModels)) throw workflowFaults.notFound(`agent ${id}`);
      return {
        id,
        source: 'code',
        state: 'ready',
        name: id,
        description: null,
        a2a: false,
        hash: null,
        problem: null,
        definition: null,
        codeDefinition: {
          name: id,
          description: null,
          model: world.agentModels[id] ?? null,
          models: [],
          tools: [],
          skills: [],
          card: [],
          instructions: null,
        },
      };
    },
    'bureau.agents.overrides.get': () => ({ overrides: { model: null } }),
    'bureau.contexts.list': () => {
      if (world.failContexts) throw workflowFaults.unavailable();
      return { contexts: world.contexts, nextOffset: null };
    },
    'bureau.schedules.list': () => {
      if (world.failBureauSchedules) throw workflowFaults.unavailable();
      return { schedules: world.schedules.filter(bureauKnows).map(bureauView), nextOffset: null };
    },
    'bureau.schedules.create': (params) => {
      // Refused before anything is written, as the Bureau refuses a chat that is not its caller's.
      if (typeof params['sessionId'] === 'string') throw workflowFaults.sessionNotFound();
      counter += 1;
      const spec = String(params['spec']);
      const schedule = scheduleFixture(`schedule-created-${String(counter)}`, 'agentRun', {
        ...(typeof params['description'] === 'string'
          ? { description: params['description'] }
          : {}),
        overlap: typeof params['overlap'] === 'string' ? params['overlap'] : 'skip',
      });
      if (/^\d+(?:ms|s|m|h|d)$/.test(spec)) {
        delete schedule.cronExpression;
        schedule.intervalMs = 60_000;
      } else {
        schedule.cronExpression = spec;
      }
      world.schedules.push(schedule);
      world.scheduleAgents[schedule.id] = String(params['agentName']);
      world.scheduleInputs[schedule.id] = String(params['input']);
      if (params['continueChat'] === true) world.scheduleContinuing.push(schedule.id);
      return bureauView(schedule);
    },
    'bureau.schedules.pause': (params) => {
      const schedule = bureauGuarded(params);
      if (schedule.status === 'active') {
        schedule.status = 'paused';
        touch(schedule);
      }
      return receipt(schedule);
    },
    'bureau.schedules.resume': (params) => {
      const schedule = bureauGuarded(params);
      if (schedule.status === 'paused') {
        schedule.status = 'active';
        touch(schedule);
      }
      return receipt(schedule);
    },
    'bureau.schedules.cancel': (params) => {
      const schedule = bureauGuarded(params);
      if (schedule.status !== 'cancelled') {
        schedule.status = 'cancelled';
        touch(schedule);
      }
      return receipt(schedule);
    },
    'bureau.schedules.skipnext': (params) => {
      const schedule = bureauGuarded(params);
      if (schedule.status === 'cancelled') throw workflowFaults.notFound('a schedule to skip');
      // A skip that names a run is refused when it is before the next run, as the Bureau does
      // inside its write; any upcoming run after it can be skipped.
      const named = params['occurrence'];
      const occurrence = typeof named === 'string' ? Date.parse(named) : schedule.nextFireAt;
      if (occurrence === null) return receipt(schedule);
      if (schedule.nextFireAt !== null && occurrence < schedule.nextFireAt) {
        throw workflowFaults.occurrenceNotNext();
      }
      const skipped = new Set(schedule.skippedOccurrences);
      if (skipped.has(occurrence)) return receipt(schedule);
      schedule.skippedOccurrences = [...skipped, occurrence].toSorted(
        (left, right) => left - right,
      );
      schedule.skipIdentities = [
        ...(schedule.skipIdentities ?? []),
        { occurrence, identity: crypto.randomUUID() },
      ];
      return receipt(schedule);
    },
    'bureau.schedules.unskip': (params) => {
      const schedule = bureauGuarded(params);
      const occurrence = Date.parse(String(params['occurrence']));
      if (schedule.nextFireAt !== null && occurrence < schedule.nextFireAt) {
        throw workflowFaults.occurrenceNotNext();
      }
      if (schedule.skippedOccurrences?.includes(occurrence) !== true) return receipt(schedule);
      const named = params['skipIdentity'];
      const identities = schedule.skipIdentities ?? [];
      const skip = identities.find((skipped) => skipped.occurrence === occurrence);
      if (named !== undefined && skip?.identity !== named) throw workflowFaults.skipChanged();
      const kept = schedule.skippedOccurrences.filter((at) => at !== occurrence);
      if (kept.length === 0) delete schedule.skippedOccurrences;
      else schedule.skippedOccurrences = kept;
      schedule.skipIdentities = identities.filter((skipped) => skipped !== skip);
      return receipt(schedule);
    },
    'bureau.schedules.runnow': (params) => {
      const schedule = bureauGuarded(params);
      return { outcome: 'started', taskId: `task-run-now-${schedule.id}` };
    },
    'bureau.schedules.missed': (params) => {
      const schedule = bureauGuarded(params);
      return {
        missed: (world.missedFires[schedule.id] ?? []).map((row) => ({
          scheduleId: schedule.id,
          owner: 'anonymous:local',
          occurrence: iso(row.occurrence),
          reason: row.reason,
          count: row.count,
          recordedAt: iso(row.occurrence + 1),
        })),
      };
    },
    'bureau.schedules.update': (params) => {
      const schedule = bureauGuarded(params);
      if (typeof params['sessionId'] === 'string') throw workflowFaults.sessionNotFound();
      if (
        typeof params['agentName'] === 'string' &&
        params['agentName'] !== world.scheduleAgents[schedule.id] &&
        world.scheduleContinuing.includes(schedule.id) &&
        params['continueChat'] !== true &&
        params['sessionId'] !== null
      ) {
        throw workflowFaults.agentApartFromChat();
      }
      const spec = String(params['spec']);
      if (/^\d+(?:ms|s|m|h|d)$/.test(spec)) {
        delete schedule.cronExpression;
        schedule.intervalMs = 60_000;
      } else {
        schedule.cronExpression = spec;
        delete schedule.intervalMs;
      }
      if (typeof params['description'] === 'string') schedule.description = params['description'];
      if (typeof params['overlap'] === 'string') schedule.overlap = params['overlap'];
      if (typeof params['agentName'] === 'string') {
        world.scheduleAgents[schedule.id] = params['agentName'];
      }
      if (typeof params['input'] === 'string') world.scheduleInputs[schedule.id] = params['input'];
      if (params['continueChat'] === true) {
        const blocker = world.scheduleBlockers[schedule.id];
        if (blocker !== undefined && 'chat' in blocker) {
          schedule.status = blocker.status;
          delete world.scheduleBlockers[schedule.id];
        }
        if (!world.scheduleContinuing.includes(schedule.id)) {
          world.scheduleContinuing.push(schedule.id);
        }
      } else if (params['sessionId'] === null) {
        world.scheduleContinuing = world.scheduleContinuing.filter((id) => id !== schedule.id);
      }
      touch(schedule);
      return receipt(schedule);
    },
    // The settings, of which only the cap on runs at once is set, and only when the world sets it.
    'bureau.settings.get': () => {
      const cap: Record<string, unknown> =
        world.maxConcurrentRuns === null
          ? {}
          : { 'engine.maxConcurrentRuns': world.maxConcurrentRuns };
      return {
        values: cap,
        effective: cap,
        running: cap,
        revision: 0,
        persisted: false,
        keys: {},
      };
    },
    'bureau.workflows.list': (params) => {
      if (world.failBureauFiles) throw workflowFaults.unavailable();
      // The Bureau counts a file's instances only for a caller that asks, as it does.
      return {
        workflows: [
          ...world.files.map((file) => ({
            ...listing(file),
            runs: params['includeRuns'] === true ? file.runs : null,
          })),
          ...world.codeWorkflows.map(({ inputSchema: _inputSchema, ...code }) => ({
            kind: 'code',
            ...code,
          })),
        ],
        nextOffset: null,
      };
    },
    // The shape the Bureau answers: every member, the code workflows without the list's `plugin` and `version`.
    'bureau.workflows.catalog': () => ({
      stepKinds: [],
      activities: world.activities,
      workflows: world.codeWorkflows.map((code) => ({
        id: code.id,
        name: code.name,
        title: code.title,
        inputSchema: code.inputSchema ?? null,
      })),
      triggers: [],
    }),
    'bureau.workflows.create': (params) => {
      const id = String(params['id']);
      if (find(id) !== undefined) {
        throw new StubFault('Conflict', 409, `The workflow file "${id}" already exists.`, {
          reason: 'workflow-file-exists',
        });
      }
      const definition = params['definition'];
      if (!isRecord(definition) || 'name' in definition) {
        throw new StubFault('InvalidParams', 400, 'Unrecognized key: "name"', {});
      }
      const file = readyFile(id, {
        description:
          typeof definition['description'] === 'string' ? definition['description'] : null,
        agent: typeof definition['agent'] === 'string' ? definition['agent'] : null,
        paused: definition['paused'] === true,
        trigger: isRecord(definition['trigger']) ? definition['trigger'] : null,
        text: JSON.stringify({ name: id, ...definition }, null, 2),
      });
      rehash(file);
      world.files.push(file);
      return written(file);
    },
    'bureau.workflows.runs.list': (params) => {
      const limit = typeof params['limit'] === 'number' ? params['limit'] : 50;
      const matching = world.runs
        .filter((run) => run.type === params['workflow'])
        .toSorted((left, right) => right.createdAt - left.createdAt);
      const runs = matching.slice(0, limit).map((run) => ({
        id: run.id,
        workflow: run.type,
        workflowVersion: 'version-1',
        status: run.status,
        createdAt: new Date(run.createdAt).toISOString(),
        updatedAt: new Date(run.updatedAt).toISOString(),
        origin: run.origin ?? null,
        steps: run.steps ?? null,
        awaitingSignal: run.awaitingSignal ?? null,
        failure: run.failure ?? null,
      }));
      return { runs, nextOffset: matching.length > limit ? limit : null };
    },
    'bureau.workflows.get': (params) => {
      const file = find(params['id']);
      if (file === undefined) throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      return file;
    },
    'bureau.workflows.internal.get': (params) => {
      const definition = world.definitions.find(
        (candidate) => candidate.name === params['id'] && candidate.origin === 'code',
      );
      if (definition === undefined) {
        throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      }
      return {
        id: definition.name,
        description: definition.description,
        version: definition.workflowVersion,
        source: {
          kind: 'code',
          text: `${definition.description ?? ''}\n\n${JSON.stringify(definition.contract, null, 2)}`,
        },
      };
    },
    'bureau.workflows.start': (params) => {
      const file = find(params['id']);
      if (file === undefined || file.state !== 'ready' || file.paused) {
        throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      }
      world.startedRuns.push({ id: file.id, input: params['input'] ?? null });
      return {
        runId: `run-started-${String(world.startedRuns.length)}`,
        workflow: file.id,
        workflowVersion: 'version-1',
      };
    },
    'bureau.workflows.revisions': (params) => {
      const id = String(params['id']);
      const savedVersions = savedVersionsOf(id);
      const revisions = Object.hasOwn(world.revisions, id) ? (world.revisions[id] ?? []) : [];
      if (savedVersions === undefined) {
        throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      }
      // The Bureau always answers both schemas, `null` for a file that declares none.
      return {
        savedVersionCount: savedVersions.length,
        revisions: revisions.map((revision) => ({
          ...revision,
          runs: {
            count: 1,
            firstRunAt: revision.firstRunAt,
            lastRunAt: revision.lastRunAt,
          },
          compatibility: revision.compatibility ?? null,
          document: {
            ...revision.document,
            inputSchema: revision.document.inputSchema ?? null,
            outputSchema: revision.document.outputSchema ?? null,
          },
        })),
      };
    },
    'bureau.workflows.pause': (params) => {
      const file = guarded(params);
      file.paused = true;
      if (file.schedule !== null) file.schedule.status = 'paused';
      changeSchedulesOf(file.id, 'paused');
      rehash(file);
      return written(file);
    },
    'bureau.workflows.resume': (params) => {
      const file = guarded(params);
      file.paused = false;
      if (file.schedule !== null) file.schedule.status = 'active';
      changeSchedulesOf(file.id, 'active');
      rehash(file);
      return written(file);
    },
    'bureau.workflows.delete': (params) => {
      const file = guarded(params);
      world.files = world.files.filter((candidate) => candidate !== file);
      return written(file);
    },
    'bureau.workflows.update': (params) => {
      const file = guarded(params);
      const definition = params['definition'];
      if (!isRecord(definition) || 'name' in definition) {
        throw new StubFault('InvalidParams', 400, 'Unrecognized key: "name"', {});
      }
      file.text = JSON.stringify({ name: file.id, ...definition }, null, 2);
      file.state = 'ready';
      file.problem = null;
      rehash(file);
      return written(file);
    },
    'bureau.workflows.signal': () => world.signalAnswer,
    'bureau.workflows.impact': (params) => {
      const file = find(params['id']);
      if (file === undefined) throw workflowFaults.notFound(`workflow ${String(params['id'])}`);
      return (
        world.impacts[file.id] ?? {
          version: null,
          previousVersion: file.version,
          changes: [],
          compatibility: null,
          inFlight: 0,
        }
      );
    },
  };

  const weftHandlers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'weft.schedules.get': (params) => {
      const schedule = findSchedule(String(params['scheduleId']));
      if (schedule === undefined)
        throw workflowFaults.notFound(`schedule ${String(params['scheduleId'])}`);
      return schedule;
    },
    'weft.schedules.list': (params) => {
      if (world.failSchedules) throw workflowFaults.unavailable();
      const items = world.schedules.filter(
        (schedule) =>
          params['workflowType'] === undefined || schedule.workflowType === params['workflowType'],
      );
      const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
      const limit = typeof params['limit'] === 'number' ? params['limit'] : 50;
      return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
    },
    'weft.workflows.definitions.list': () => ({
      definitions: world.definitions.map(
        ({ contractHash: _hash, contract: _contract, ...summary }) => summary,
      ),
    }),
    'weft.workflows.definitions.get': (params) => {
      const found = world.definitions.find((definition) => definition.name === params['name']);
      if (found === undefined)
        throw workflowFaults.notFound(`definition ${String(params['name'])}`);
      return found;
    },
    'weft.workflows.start': (params) => {
      world.engineStarts.push({ type: String(params['type']), input: params['input'] ?? null });
      return { id: `engine-run-${String(world.engineStarts.length)}` };
    },
    'weft.workflows.list': (params) => {
      const status = params['status'];
      const statuses = typeof status === 'string' ? [status] : Array.isArray(status) ? status : [];
      const createdAt = params['createdAt'];
      const since =
        isRecord(createdAt) && typeof createdAt['gte'] === 'number' ? createdAt['gte'] : 0;
      const before =
        isRecord(createdAt) && typeof createdAt['lt'] === 'number'
          ? createdAt['lt']
          : Number.POSITIVE_INFINITY;
      const matching = world.runs
        .filter(
          (run) =>
            (params['type'] === undefined || run.type === params['type']) &&
            (statuses.length === 0 || statuses.includes(run.status)) &&
            run.createdAt >= since &&
            run.createdAt < before,
        )
        .toSorted((left, right) => right.createdAt - left.createdAt);
      // A page is `limit` runs from `offset`, and the total counts every match, as the engine does.
      const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
      const limit = typeof params['limit'] === 'number' ? params['limit'] : matching.length;
      return {
        items: matching.slice(offset, offset + limit).map((run) => ({ version: '1', ...run })),
        total: matching.length,
        offset,
        limit,
      };
    },
    // The runs counted by the one dimension asked for (`type` or `status`), among those whose status
    // the filter names, as the engine counts them.
    'weft.workflows.aggregate': (params) => {
      const status = params['status'];
      const statuses = typeof status === 'string' ? [status] : Array.isArray(status) ? status : [];
      const counts = new Map<string, number>();
      for (const run of world.runs) {
        if (statuses.length > 0 && !statuses.includes(run.status)) continue;
        const key = params['groupBy'] === 'type' ? run.type : run.status;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const groups = [...counts].map(([key, count]) => ({ key, count }));
      return {
        total: groups.reduce((sum, group) => sum + group.count, 0),
        groups,
        truncated: false,
      };
    },
    'weft.workflows.revisions.list': (params) =>
      world.installedRevisions[String(params['name'])] ?? [],
    'weft.workflows.active.get': () => {
      throw workflowFaults.notFound('active revision');
    },
  };

  /** The engine's schedule routes: `GET /schedules`, `GET|PATCH|DELETE /schedules/:schedule`, and `POST` to create, pause, or resume. */
  const answerSchedule = (
    id: string | undefined,
    action: string | undefined,
    init: RequestInit | undefined,
    url: URL,
  ): Response => {
    const method = init?.method ?? 'GET';
    if (id === undefined) {
      if (method === 'POST') {
        const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
        const request = isRecord(body) ? body : {};
        calls.push({ method: 'POST /schedules', params: request });
        counter += 1;
        const created = scheduleFixture(
          typeof request['id'] === 'string' ? request['id'] : `schedule-engine-${String(counter)}`,
          String(request['type']),
          typeof request['description'] === 'string' ? { description: request['description'] } : {},
        );
        // A fixture is on a cron cadence; one made with an interval has no cron expression.
        if (typeof request['every'] === 'number') {
          delete created.cronExpression;
          created.intervalMs = request['every'];
        }
        world.schedules.push(created);
        return Response.json({ id: created.id });
      }
      calls.push({ method: 'GET /schedules', params: Object.fromEntries(url.searchParams) });
      if (world.failSchedules) {
        return new Response('The schedules are unavailable.', { status: 422 });
      }
      const type = url.searchParams.get('workflowType');
      const items = world.schedules.filter((s) => type === null || s.workflowType === type);
      return Response.json({ items, total: items.length });
    }
    const verb = action === undefined ? method : `${method} ${action}`;
    calls.push({ method: `${verb} /schedules/:schedule`, params: { id } });
    const schedule = findSchedule(decodeURIComponent(id));
    if (method === 'GET') return Response.json(schedule ?? null);
    if (schedule === undefined) return new Response('Not found', { status: 404 });
    if (action === 'pause' && schedule.status === 'active') {
      schedule.status = 'paused';
      touch(schedule);
    } else if (action === 'resume' && schedule.status === 'paused') {
      schedule.status = 'active';
      touch(schedule);
    } else if (method === 'DELETE' && schedule.status !== 'cancelled') {
      schedule.status = 'cancelled';
      touch(schedule);
    } else if (method === 'PATCH') {
      const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      const request = isRecord(body) ? body : {};
      calls.push({ method: 'PATCH /schedules/:schedule body', params: request });
      if (typeof request['cronExpression'] === 'string') {
        schedule.cronExpression = request['cronExpression'];
        delete schedule.intervalMs;
      } else if (typeof request['every'] === 'number') {
        schedule.intervalMs = request['every'];
        delete schedule.cronExpression;
      }
      if (typeof request['description'] === 'string') schedule.description = request['description'];
      if (typeof request['overlap'] === 'string') schedule.overlap = request['overlap'];
      touch(schedule);
    }
    return new Response(null, { status: 204 });
  };

  const restoreFetch = installFetchImplementation(async (input, init) => {
    const url = new URL(urlOf(input), 'http://localhost');
    if (url.pathname === '/host/providers') {
      const connected = world.providerConnected;
      return Response.json({
        configurationRevision: null,
        providers: [{ name: 'anthropic', configured: connected, hasKey: connected, connected }],
        catalog: [],
        models: [],
      });
    }
    if (url.pathname === '/host/paths') {
      if (world.workflowDirectory === null) return new Response('Not found', { status: 404 });
      return Response.json(
        world.hostMode === 'remote'
          ? stubRemoteHostPaths()
          : stubHostPaths(STUB_AGENT_DIRECTORY, world.workflowDirectory),
      );
    }
    if (url.pathname === '/host/plugins') {
      if (world.hostPlugins === null) return new Response('Not found', { status: 404 });
      return Response.json({
        configurationRevision: null,
        plugins: world.hostPlugins.map(({ name, title }) => ({
          descriptor: {
            name,
            title,
            version: '1.0.0',
            description: '',
            required: false,
            enabledByDefault: false,
          },
          source: 'folder',
          location: `/plugins/${name}`,
          status: 'running',
          problems: [],
          contributions: [],
          enabled: true,
          configuration: {},
          configurationSchema: null,
          running: { enabled: true, configuration: {} },
          secrets: [],
          restartRequired: false,
        })),
        unloaded: [],
      });
    }
    const scheduleRoute = url.pathname.endsWith('/jsonrpc')
      ? null
      : /\/schedules(?:\/([^/]+)(?:\/(pause|resume))?)?$/.exec(url.pathname);
    if (scheduleRoute !== null) {
      return answerSchedule(scheduleRoute[1], scheduleRoute[2], init, url);
    }
    if (typeof init?.body === 'string') {
      const body: unknown = JSON.parse(init.body);
      if (!isRecord(body) || typeof body['method'] !== 'string') {
        return new Response('Bad request', { status: 400 });
      }
      const method = body['method'];
      const params = isRecord(body['params']) ? body['params'] : {};
      calls.push({ method, params });
      // A Bureau method is answered on `/bureau/jsonrpc` and on the composed `/jsonrpc` alike.
      const bureau = url.pathname.startsWith('/bureau') || method.startsWith('bureau.');
      const handler =
        overrides.get(method) ?? (bureau ? bureauHandlers[method] : weftHandlers[method]);
      if (handler === undefined) {
        return Response.json({ error: `The stub has no handler for ${method}.` }, { status: 500 });
      }
      try {
        return Response.json({ jsonrpc: '2.0', id: body['id'], result: await handler(params) });
      } catch (error) {
        if (!(error instanceof StubFault)) throw error;
        return Response.json({
          jsonrpc: '2.0',
          id: body['id'],
          error: {
            code: -32000,
            message: error.message,
            data: { ...error.data, weftCode: error.weftCode, httpStatus: error.httpStatus },
          },
        });
      }
    }
    if (url.pathname.endsWith('/workflows')) {
      calls.push({ method: 'GET /workflows', params: Object.fromEntries(url.searchParams) });
      const type = url.searchParams.get('type');
      const statuses = url.searchParams.getAll('status');
      const matching = world.runs
        .filter(
          (run) =>
            (type === null || run.type === type) &&
            (statuses.length === 0 || statuses.includes(run.status)),
        )
        .toSorted((left, right) => right.createdAt - left.createdAt);
      const limit = Number(url.searchParams.get('limit') ?? matching.length);
      return Response.json({ items: matching.slice(0, limit), total: matching.length });
    }
    return new Response('Not found', { status: 404 });
  });

  return {
    world,
    calls,
    callsTo: (method) => calls.filter((call) => call.method === method),
    on: (method, handler) => {
      overrides.set(method, handler);
    },
    file: (id) => find(id),
    client: new HttpClient({ baseUrl: 'http://localhost/api' }),
    restore: restoreFetch,
  };
}
