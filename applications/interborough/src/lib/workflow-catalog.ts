/**
 * The Workflows area's data: which workflow types exist, and which service each belongs to.
 *
 * Two services answer. The engine's catalog (`weft.workflows.definitions.*`) lists every type it
 * can run, those code registered and those it loaded from a source. The Bureau (`bureau.workflows.*`)
 * lists the workflow files, JSON documents that agents and people write; the engine loads each ready
 * one as a source whose name is the file's identifier. The two are joined on that name.
 *
 * - A type the engine holds as a source with no Bureau file is left out. It is a file that was
 *   deleted and that the engine has not yet forgotten, so leaving it out makes the list read the
 *   same before and after a restart.
 * - A Bureau file is listed whether or not the engine has a definition for it: an invalid file never
 *   has one, and a ready one has none until the engine applies it.
 * - A type with no file is code-defined. `origin` records how the engine loaded a type, never who
 *   wrote it, so a type is agent-authored exactly when the Bureau holds a file for it.
 */
import { RUN_ENGINE_WORKFLOW_TYPES } from '@lostgradient/operative/run-engine-workflow-types';
import type { FailureCategory, HttpClient, ScheduleStatus } from '@lostgradient/weft';
import { z } from 'zod';

import type { Fetcher } from './bureau-client.ts';
import { classifyFault } from './faults.ts';
import {
  getWorkflowFile,
  listWorkflowEntries,
  type CodeWorkflowListing,
  type WorkflowDocument,
  type WorkflowFileDetail,
  type WorkflowFileListing,
  type WorkflowProblem,
  type WorkflowRunCounts,
} from './workflow-files.ts';

type DefinitionList = Awaited<
  ReturnType<HttpClient['operations']['weft.workflows.definitions.list']>
>;
type DefinitionGet = Awaited<
  ReturnType<HttpClient['operations']['weft.workflows.definitions.get']>
>;

/** One workflow type as `weft.workflows.definitions.list` summarises it. */
export type DefinitionSummary = DefinitionList['definitions'][number];

/** One workflow type with the full contract of its active revision. */
export type DefinitionDetail = DefinitionGet;

type Options = { readonly signal?: AbortSignal; readonly fetch?: Fetcher };

/** The largest page `weft.workflows.definitions.list` answers. */
const DEFINITION_PAGE_SIZE = 1000;

/** Every workflow type the engine can run, following the pages to the end. */
export async function listDefinitions(client: HttpClient): Promise<readonly DefinitionSummary[]> {
  const definitions: DefinitionSummary[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page: DefinitionList = await client.operations['weft.workflows.definitions.list']({
      limit: DEFINITION_PAGE_SIZE,
      offset,
    });
    definitions.push(...page.definitions);
    offset = page.nextOffset;
  }
  return definitions;
}

/** Runs `read`, and answers `undefined` for a `NotFound` fault, which is an answer here. Anything else is thrown. */
export async function orNotFound<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (classifyFault(error)?.kind === 'not-found') return undefined;
    throw error;
  }
}

/**
 * One workflow type with its contract, or `undefined` when the engine has no such type. A name the
 * engine refuses before it looks (one with a dot in it) names no type either, as the Bureau
 * answers for it: it is missing, not a failure.
 */
export async function getDefinition(
  client: HttpClient,
  name: string,
): Promise<DefinitionDetail | undefined> {
  try {
    return await client.operations['weft.workflows.definitions.get']({ name });
  } catch (error) {
    const kind = classifyFault(error)?.kind;
    if (kind === 'not-found' || kind === 'invalid') return undefined;
    throw error;
  }
}

/** How long a load of the list stays fresh, so the view frame's probe and the page share one. */
export const CATALOG_STALE_TIME_MS = 5_000;

/** One row of the list: a workflow type, with the parts of each service that know it. */
export type CatalogRow = {
  readonly name: string;
  /** `agent-authored` exactly when the Bureau holds a file for the name. */
  readonly kind: 'code' | 'agent-authored';
  /** The agent that wrote the file, when it names one. */
  readonly agent: string | null;
  /** What the workflow is for: the file's own words, else the engine's description of the type. */
  readonly description: string | null;
  /** Whether the Bureau itself registers the type to run agents, goals, and its heartbeat. */
  readonly engine: boolean;
  /** How busy the workflow is, when the Bureau counts it (a file that loaded). A code type's are read apart. */
  readonly runs: WorkflowRunCounts | null;
  /** The file's trigger as written, for a file that loaded. */
  readonly trigger: Readonly<Record<string, unknown>> | null;
  /** The Bureau's file, for an agent-authored type. */
  readonly file: WorkflowFileListing | null;
  /** Why the Bureau cannot use the file, when it cannot. */
  readonly problem: WorkflowProblem | null;
  /** The category the engine gave a source that failed to load. */
  readonly failure: FailureCategory | null;
};

/**
 * The name the engine holds a plugin's code workflow under: its listed `plugin:name` with the colon
 * written `__` (`demo:echo-input` is `demo__echo-input`). Derived from the Bureau's own listing, so
 * this module keeps no copy of the identifier grammar to drift from it.
 */
function engineNameOf(code: CodeWorkflowListing): string {
  return code.id.replace(':', '__');
}

/**
 * Joins the engine's definitions with the Bureau's files on the name. See the module's rules. The
 * code workflows plugins contributed (`code`, the listing's `kind: 'code'` entries) are the
 * builder's to offer, so the list leaves out the engine's definition of each.
 */
export function joinCatalog(
  definitions: readonly DefinitionSummary[],
  files: readonly WorkflowFileListing[],
  code: readonly CodeWorkflowListing[] = [],
): CatalogRow[] {
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));
  const fileIds = new Set(files.map((file) => file.id));
  const pluginNames = new Set(code.map(engineNameOf));
  const rows: CatalogRow[] = [];

  for (const file of files) {
    const definition = byName.get(file.id);
    rows.push({
      name: file.id,
      kind: 'agent-authored',
      agent: file.agent,
      description: file.description ?? definition?.description ?? null,
      engine: false,
      runs: file.runs,
      trigger: file.trigger,
      file,
      problem: file.problem,
      failure:
        definition?.state === 'failed' && definition.origin === 'source'
          ? definition.lastFailureCategory
          : null,
    });
  }
  for (const definition of definitions) {
    if (fileIds.has(definition.name)) continue;
    // A source with no file is a deleted file the engine has not yet forgotten.
    if (definition.origin === 'source') continue;
    // A plugin's code workflow is the engine's `plugin__name`, and the Bureau lists it as a `code`
    // entry; the builder offers it as a step, and the list shows files and the Bureau's own types.
    if (pluginNames.has(definition.name)) continue;
    rows.push({
      name: definition.name,
      kind: 'code',
      agent: null,
      description: definition.description,
      engine: isEngineType(definition.name),
      runs: null,
      trigger: null,
      file: null,
      problem: null,
      failure: null,
    });
  }
  return rows.toSorted((first, second) => compareNames(first.name, second.name));
}

/**
 * Whether a type is one the Bureau registers itself to run agents, goals, and its heartbeat
 * (`RUN_ENGINE_WORKFLOW_TYPES`). A person never starts one, so the catalog keeps them apart.
 */
export function isEngineType(name: string): boolean {
  return (RUN_ENGINE_WORKFLOW_TYPES as readonly string[]).includes(name);
}

/** The order the engine lists types in: by code point, not by locale. */
function compareNames(first: string, second: string): number {
  if (first === second) return 0;
  return first < second ? -1 : 1;
}

/** The list: every definition and every file, joined. */
export async function loadCatalog(client: HttpClient, options?: Options): Promise<CatalogRow[]> {
  const [definitions, entries] = await Promise.all([
    listDefinitions(client),
    listWorkflowEntries({ ...options, includeRuns: true }),
  ]);
  return joinCatalog(definitions, entries.files, entries.code);
}

/** What one workflow type is, with what each service says of it. */
export type WorkflowResolution =
  | { readonly kind: 'code'; readonly definition: DefinitionDetail }
  | {
      readonly kind: 'agent-authored';
      readonly file: WorkflowFileDetail;
      /** The engine's definition of the file's document: absent for an invalid file, or one not yet applied. */
      readonly definition: DefinitionDetail | undefined;
    };

/**
 * Which service a type belongs to, or `undefined` when neither answers for it.
 *
 * The Bureau having the file makes the type agent-authored. With no file, the engine decides: a
 * code-defined type exists, and one it holds only as a source is a deleted file that it has not yet
 * forgotten, which does not exist. A failure of either service is thrown, and is never read as a
 * missing type.
 */
export async function resolveWorkflow(
  client: HttpClient,
  type: string,
  options?: Options,
): Promise<WorkflowResolution | undefined> {
  const [file, definition] = await Promise.all([
    orNotFound(getWorkflowFile(type, options)),
    getDefinition(client, type),
  ]);
  if (file === undefined) {
    if (definition === undefined || definition.origin === 'source') return undefined;
    return { kind: 'code', definition };
  }
  // An invalid file has no definition section, even if the engine still holds an earlier one.
  const loaded = file.state === 'ready' && definition?.origin === 'source' ? definition : undefined;
  return { kind: 'agent-authored', file, definition: loaded };
}

/** The schedules that start a type: the active and the paused, never a cancelled generation. */
export function startingSchedules<T extends { readonly status: ScheduleStatus }>(
  schedules: readonly T[],
): T[] {
  return schedules.filter((schedule) => schedule.status !== 'cancelled');
}

/** What a file can be asked to do. */
export type FileActions = {
  readonly pause: boolean;
  readonly resume: boolean;
  readonly delete: boolean;
  readonly edit: boolean;
  readonly signal: boolean;
};

/**
 * The actions a file offers. A write names the file's hash, so a file with none, which the Bureau
 * could not read, offers none. A file the Bureau cannot use cannot be paused, resumed, or sent a
 * signal, but it can be fixed or removed.
 */
export function availableActions(file: Pick<WorkflowFileListing, 'state' | 'hash'>): FileActions {
  const writable = file.hash !== null;
  const ready = file.state === 'ready';
  return {
    pause: ready && writable,
    resume: ready && writable,
    delete: writable,
    edit: writable,
    signal: ready,
  };
}

/** The signal names a document's steps wait for, once each, in order. */
export function awaitedSignals(document: WorkflowDocument | undefined): string[] {
  const names: string[] = [];
  for (const step of document?.steps ?? []) {
    const signal = step['signal'];
    if (step.kind === 'await-signal' && typeof signal === 'string' && !names.includes(signal)) {
      names.push(signal);
    }
  }
  return names;
}

/** The signal name a form starts with: the trigger's, when the trigger is a signal, else the first one a step awaits. */
export function defaultSignalName(document: WorkflowDocument | undefined): string {
  if (document === undefined) return '';
  const name = document.trigger['name'];
  if (document.trigger.kind === 'signal' && typeof name === 'string') return name;
  return awaitedSignals(document)[0] ?? '';
}

const instancePageSchema = z.object({
  total: z.number(),
  items: z.array(z.object({ createdAt: z.number() })),
});

/** How far back a quiet type's newest instance is looked for before its whole history is read. */
const QUIET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** What the engine says of a code-defined type's activity: its instance counts and its schedules. */
export type CodeActivity = {
  /** `null` when the engine would not count. A count that could not be read is never shown as zero. */
  readonly runs: CodeRunCounts | null;
  /** The schedules that start the type, `null` when the engine would not list them. */
  readonly schedules:
    readonly { readonly cronExpression?: string; readonly intervalMs?: number }[] | null;
};

/** The engine's aggregate-only activity for a code-defined type. It has no run receipt or progress. */
export type CodeRunCounts = {
  /** Number of currently running instances. */
  readonly running: number;
  /** Number of instances created during the viewer's local day. */
  readonly today: number;
  /** Creation time of the most recent run, or null when none exists. */
  readonly lastRunAt: string | null;
};

/**
 * The instance counts and the schedules of each named code-defined type, from the engine's own
 * totals (`weft.workflows.list` with `limit: 1`, which still answers the total) and its schedule
 * list. A type whose reads fail has `null` for what failed: the page says nothing of it.
 */
export async function loadCodeActivity(
  client: HttpClient,
  names: readonly string[],
  now: number = Date.now(),
): Promise<ReadonlyMap<string, CodeActivity>> {
  const list = async (filter: Record<string, unknown>) =>
    instancePageSchema.parse(
      await client.operations['weft.workflows.list']({ ...filter, limit: 1 }),
    );
  // The browser clock supplies the viewer’s local day, including days with a clock change.
  const localDayStart = new Date(now).setHours(0, 0, 0, 0);
  async function runsOf(type: string): Promise<CodeRunCounts | null> {
    try {
      // The engine narrows by its type, status, and created-at indexes before it loads any state,
      // so each read loads only the instances it counts.
      const [running, today] = await Promise.all([
        list({ type, status: ['running'] }),
        list({ type, createdAt: { gte: localDayStart } }),
      ]);
      // The engine lists newest first, so the one item of a page is the newest in its window. A type
      // that ran today has its newest already; a quiet one looks back further, and reads its whole
      // history only as the last resort.
      let last = today.items[0];
      for (const windowMs of [QUIET_WINDOW_MS, undefined]) {
        if (last !== undefined) break;
        const page = await list({
          type,
          ...(windowMs === undefined ? {} : { createdAt: { gte: now - windowMs } }),
        });
        last = page.items[0];
      }
      return {
        running: running.total,
        today: today.total,
        lastRunAt: last === undefined ? null : new Date(last.createdAt).toISOString(),
      };
    } catch {
      return null;
    }
  }
  async function schedulesOf(type: string): Promise<CodeActivity['schedules']> {
    try {
      const page = await client.operations['weft.schedules.list']({ workflowType: type });
      return startingSchedules(page.items);
    } catch {
      return null;
    }
  }
  const entries = await Promise.all(
    names.map(async (name) => {
      const [runs, schedules] = await Promise.all([runsOf(name), schedulesOf(name)]);
      return [name, { runs, schedules }] as const;
    }),
  );
  return new Map(entries);
}

/** How often one type Interborough runs itself has run, as the engine counts it. */
export type InternalActivity = {
  /** Every instance of the type, finished or not. */
  readonly runs: number;
  /** When the newest instance began (ISO 8601), or `null` for a type that has not run. */
  readonly lastRunAt: string | null;
};

/**
 * The total and the newest instance of each named type, from one `weft.workflows.list` read of one
 * item each: the engine lists newest first and still answers the total of every match. A type whose
 * read fails has `null`, so the page leaves its cells blank instead of showing zero runs.
 */
export async function loadInternalActivity(
  client: HttpClient,
  names: readonly string[],
): Promise<ReadonlyMap<string, InternalActivity | null>> {
  async function activityOf(type: string): Promise<InternalActivity | null> {
    try {
      const page = instancePageSchema.parse(
        await client.operations['weft.workflows.list']({ type, limit: 1 }),
      );
      const [newest] = page.items;
      return {
        runs: page.total,
        lastRunAt: newest === undefined ? null : new Date(newest.createdAt).toISOString(),
      };
    } catch {
      return null;
    }
  }
  const entries = await Promise.all(
    names.map(async (name) => [name, await activityOf(name)] as const),
  );
  return new Map(entries);
}
