/**
 * A Bureau whose hooks and workflow files start workflows, for the tests of whose those are
 * (COR-3690). A test file calls `cleanUp` of `expired-reviews.test-support.ts` from its own
 * `afterEach`.
 */
import { type AuthenticatedPrincipal, principalFromApiKey } from '@lostgradient/backchannel';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentDefinitions } from '../agent-catalog.ts';
import type { Bureau } from '../bureau-types/facade.ts';
import type { WorkflowSource } from '../sources/definition-source.ts';
import { workflowFileDirectory } from '../sources/workflow-file-directory.ts';
import type { RunStarter } from '../run-starter.ts';
import {
  type ApprovalWorld,
  type ApprovalWorldOptions,
  cleanups,
  createApprovalWorld,
  DAY,
  HOUR,
  memberOf,
  person,
  serveCallers,
} from './expired-reviews.test-support.ts';
import { createCheckValidator } from './goal-fixtures.test-support.ts';
import {
  contributionCatalog,
  createTickerController,
} from './workflow-contributions.test-support.ts';
import { workflowFileText } from './workflow-file-fixtures.test-support.ts';

export const owner = 'owner:admin';
export const callers = {
  key: memberOf('service', { method: 'api-key', owner, manages: true }),
  administrator: memberOf('admin', { owner, manages: true }),
};
/** The same two on a host with no workspace, which alone schedules workflows. */
export const callersWithoutWorkspace: typeof callers = {
  key: principalFromApiKey({
    subject: 'service',
    scopes: [
      'bureau.schedules:read',
      'bureau.schedules:write',
      'bureau.workflows:write',
      'bureau.hooks:write',
      'bureau.events:observe-all',
    ],
  }),
  administrator: person as AuthenticatedPrincipal,
};
export type Who = keyof typeof callers;
export type Served = ReturnType<typeof serveCallers>;

/** Runs the Bureau's timers as they are an hour from now, which fires an hourly schedule once. */
export const anHourLater = (bureau: Bureau<AgentDefinitions>) => bureau.maintain(Date.now() + HOUR);

/** A directory of two workflow files of nobody's in particular. */
export async function workflowDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-run-starter-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const workflows = join(directory, 'workflows');
  await mkdir(workflows);
  await writeFile(
    join(workflows, 'digest.json'),
    workflowFileText('digest', {
      agent: 'payer',
      trigger: { kind: 'schedule', spec: '30d' },
      steps: [
        { kind: 'activity', handler: 'agent', input: { agent: 'payer', message: 'Charge it' } },
      ],
    }),
  );
  await writeFile(
    join(workflows, 'on-go.json'),
    workflowFileText('on-go', {
      agent: 'payer',
      trigger: { kind: 'signal', name: 'go' },
      steps: [
        { kind: 'activity', handler: 'agent', input: { agent: 'payer', message: 'Charge it' } },
      ],
    }),
  );
  return workflows;
}

/** `kind: 'file'` is an agent whose tools a chat's permission mode covers. */
export async function open(
  options: Pick<ApprovalWorldOptions, 'generate' | 'kind' | 'storage' | 'bureauOptions'> & {
    /** The directory of the workflow files; one of its own without it. */
    readonly workflows?: string;
  } = {},
): Promise<{ world: ApprovalWorld; bureau: Bureau<AgentDefinitions>; workflows: string }> {
  const workflows = options.workflows ?? (await workflowDirectory());
  const world = await createApprovalWorld({
    kind: options.kind ?? 'code',
    authority: async (run) =>
      run.startedBy === undefined
        ? undefined
        : { mayAnswer: () => true, lifetimeMilliseconds: DAY },
    ...(options.generate === undefined ? {} : { generate: options.generate }),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    bureauOptions: {
      validators: [createCheckValidator()],
      workflowSource: workflowFileDirectory(workflows, { watch: false }),
      ...options.bureauOptions,
    },
  });
  cleanups.push(() => world.dispose());
  return { world, bureau: await world.open(), workflows };
}

export const serve = (
  bureau: Bureau<AgentDefinitions>,
  as: typeof callers = callers,
  a2aAgents: readonly string[] = [],
): Served => serveCallers(bureau, as, { publicUrl: 'http://localhost', a2aAgents });

const WRITES: ReadonlySet<string | symbol> = new Set([
  'put',
  'delete',
  'batch',
  'conditionalBatch',
]);

/** A view of a store that a test can have refuse or hold what it is asked to write. */
export interface TamperedStorage {
  readonly storage: Storage;
  /** Refuses to write any key which contains this. */
  refuses: string | undefined;
  /** Has the next read or write of a key that contains `fragment` wait; `reached` hears of it. */
  holds:
    | {
        readonly fragment: string;
        readonly until: Promise<unknown>;
        readonly reached?: () => void;
      }
    | undefined;
}

function keysOf(operations: unknown): readonly string[] {
  if (typeof operations === 'string') return [operations];
  return Array.isArray(operations)
    ? operations.map((operation: { readonly key: string }) => operation.key)
    : [];
}

export function tampered(target: Storage): TamperedStorage {
  const view: TamperedStorage = {
    refuses: undefined,
    holds: undefined,
    storage: new Proxy(target, {
      get(base, property) {
        // A scoped view would write past this one.
        if (property === 'scoped') return undefined;
        const member = Reflect.get(base, property) as unknown;
        if (typeof member !== 'function') return member;
        const writes = WRITES.has(property);
        if (!writes && property !== 'get') return member.bind(base) as unknown;
        return async (...given: unknown[]) => {
          const keys = keysOf(property === 'conditionalBatch' ? given[1] : given[0]);
          const { holds } = view;
          if (holds !== undefined && keys.some((key) => key.includes(holds.fragment))) {
            view.holds = undefined;
            holds.reached?.();
            await holds.until;
          }
          const { refuses } = view;
          if (writes && refuses !== undefined && keys.some((key) => key.includes(refuses))) {
            throw new Error('the store does not answer');
          }
          return Reflect.apply(member, base, given) as unknown;
        };
      },
    }),
  };
  return view;
}

export const TARGET = { type: 'start-workflow', workflowId: 'target' } as const;
export const SCHEDULE = { kind: 'schedule', spec: '1h' };
export const PLUGIN_TRIGGER = { kind: 'x:ticker', channel: 'news' };
export const FILE_RECORD = 'bureau-workflow-starter:v1:';

/** A definition whose one step answers `input`. */
export const definitionOf = (trigger: object, input = 'hello', more: object = {}) => ({
  trigger,
  steps: [{ kind: 'activity', handler: 'x:y', input }],
  ...more,
});

/** What one of several hosts of an automation is opened over; each part is its own without it. */
export interface AutomationOptions {
  readonly storage?: Storage;
  readonly workflows?: string;
  /** Wraps the source this host reads and writes the workflow files through. */
  readonly source?: (source: WorkflowSource) => WorkflowSource;
  readonly bureauOptions?: ApprovalWorldOptions['bureauOptions'];
}

/** A Bureau with hooks and a plugin trigger, and a workflow of the administrator's to start. */
export async function openAutomation(options: AutomationOptions = {}) {
  const ticker = createTickerController();
  const store = tampered(options.storage ?? new MemoryStorage());
  const reported: string[] = [];
  const ran: unknown[] = [];
  const directory = options.workflows ?? (await workflowDirectory());
  const source = workflowFileDirectory(directory, { watch: false });
  const { world, bureau, workflows } = await open({
    storage: store.storage,
    workflows: directory,
    generate: async () => ({ content: 'Done.', toolCalls: [] }),
    bureauOptions: {
      workflowSource: options.source?.(source) ?? source,
      hooks: {},
      answerEncryption: { current: await generateEncryptionKey() },
      contributionCatalog: contributionCatalog({
        activityVersion: '1',
        ticker,
        activity: {
          name: 'y',
          execute: ({ input }: { input: unknown }) => {
            if (input === 'fail') throw new Error('the step failed');
            return ran.push(input);
          },
        },
      }),
      onDiagnostic: ({ message }) => void reported.push(message),
      ...options.bureauOptions,
    },
  });
  const automation = {
    bureau,
    served: serve(bureau, callersWithoutWorkspace, ['payer']),
    ticker,
    store,
    reported,
    ran,
    workflows,
    async reopen() {
      automation.bureau = await world.open();
      automation.served = serve(automation.bureau, callersWithoutWorkspace, ['payer']);
    },
    stop: () => world.dispose(),
  };
  if ((await readFile(automation, 'target')) === undefined) {
    await saveFile(automation, 'administrator', 'target', definitionOf({ kind: 'manual' }));
  }
  return automation;
}
export type Automation = Awaited<ReturnType<typeof openAutomation>>;

/** Calls an operation that is to go through, as `who`. */
export async function call(served: Served, who: Who, operation: string, input: object) {
  const { result, error } = await served.rpc(who, operation, input);
  expect(error).toBeUndefined();
  return result;
}

export const readFile = ({ served }: Pick<Automation, 'served'>, id: string) =>
  served.rpc('administrator', 'bureau.workflows.get', { id }).then(({ result }) => result);

/** Saves workflow `id` as `who`, whether or not it is there. */
export async function saveFile(
  automation: Pick<Automation, 'served'>,
  who: Who,
  id: string,
  definition: object,
) {
  const current = await readFile(automation, id);
  await call(
    automation.served,
    who,
    `bureau.workflows.${current === undefined ? 'create' : 'update'}`,
    { id, definition, ...(current === undefined ? {} : { expectedHash: current.hash }) },
  );
}

export async function switchFile(
  automation: Automation,
  who: Who,
  id: string,
  to: 'pause' | 'resume',
) {
  const { hash } = await readFile(automation, id);
  await call(automation.served, who, `bureau.workflows.${to}`, { id, expectedHash: hash });
}

export async function createHook(
  { bureau }: Automation,
  events: readonly string[],
): Promise<string> {
  const created = await bureau.hooks!.create({ action: TARGET, events });
  return created.id;
}

// The local person has no scopes, which writing what a hook does needs over HTTP.
export const updateHook = (
  { bureau, served }: Automation,
  who: Who,
  hookId: string,
  change: object,
) =>
  who === 'key'
    ? call(served, who, 'bureau.hooks.update', { hookId, ...change })
    : bureau.hooks!.update(hookId, change);

/** The instances of workflow `id`, newest first. */
export async function instancesOf({ bureau }: Automation, id: string): Promise<string[]> {
  const page = await bureau.workflows!.listRuns({ workflow: id, limit: 50, offset: 0 });
  return page.runs.map((run) => run.id);
}

/** What `set` starts of workflow `id`. */
export async function startedBy(automation: Automation, id: string, set: () => Promise<unknown>) {
  const before = new Set(await instancesOf(automation, id));
  await set();
  let started: string | undefined;
  await waitUntil(
    async () => {
      const now = await instancesOf(automation, id);
      started = now.find((instance) => !before.has(instance));
      return started !== undefined;
    },
    { message: `an instance of ${id}` },
  );
  await ended(automation, started!);
  return started!;
}

export async function ended({ bureau }: Automation, instance: string): Promise<string> {
  let status = '';
  await waitUntil(
    async () => {
      const run = await bureau.workflows!.getRun(instance);
      status = run?.status ?? '';
      return status === 'completed' || status === 'failed';
    },
    { message: 'the instance to end' },
  );
  return status;
}

/** Has a run begin as `begins` says, and end. */
export async function aRunEnds({ bureau }: Automation, begins?: RunStarter): Promise<void> {
  const run = await bureau.tasks.start('payer', 'Hello', { principal: owner, startedBy: begins });
  await run.result();
}

/** The hook's newest delivery, once it has settled. */
export async function deliveryOf({ served }: Automation, hookId: string) {
  let newest: any;
  await waitUntil(
    async () => {
      const listed = await served.rpc('administrator', 'bureau.hooks.deliveries', { hookId });
      newest = listed.result.deliveries[0];
      return newest !== undefined && newest.status !== 'pending';
    },
    { message: 'the delivery to settle' },
  );
  return newest;
}

/** Has the record of who last wrote a file say what no Bureau writes. */
export async function unreadable({ bureau }: Automation): Promise<void> {
  const kv = bureau.internals.kv!;
  const keys = await kv.list(FILE_RECORD);
  expect(keys).toHaveLength(1);
  await kv.set(keys[0]!, JSON.stringify({ version: 1, startedBy: 'someone' }));
}

/** A person's retry of an instance that did not run is no way to have it run as theirs. */
export async function retryDoesNothing(automation: Automation, runId: string): Promise<void> {
  const retried = await automation.served.rpc('administrator', 'bureau.workflows.runs.retry', {
    runId,
    step: 1,
  });
  expect(retried.error).toBeDefined();
  expect(await ended(automation, runId)).toBe('failed');
  expect(automation.ran).toEqual([]);
}
