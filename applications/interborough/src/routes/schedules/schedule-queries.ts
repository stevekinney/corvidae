/**
 * Data-fetching + mutation helpers for the Schedules domain (Track B, plan
 * §4, §9.3). Plain, framework-free functions over `HttpClient` — the
 * `.svelte` files wire these into `createQuery`/`createMutation`
 * (`@tanstack/svelte-query`); this module stays unit-testable without a DOM.
 *
 * List queries reuse the frozen `queryKeys.schedules.list` from
 * `src/lib/query.ts` (T1.5's shared key, already registered with
 * `keepPreviousData` there). `scheduleDetailQueryKey` is this track's own
 * addition — `src/lib/query.ts` didn't define one — kept in the same tuple
 * shape (`['schedules', 'detail', id]`) the frozen module's own
 * `workflows.detail`/`schedules.list` keys use, per PROJECT-BRIEF: "if
 * something genuinely blocks you … make the smallest local workaround"
 * rather than editing the frozen file for one missing key.
 */
import type {
  Duration,
  HttpClient,
  PaginatedResult,
  ScheduleFilter,
  ScheduleOptions,
  ScheduleOverlapPolicy,
  ScheduleRevisionPolicy,
  ScheduleSpec,
  ScheduleSummary,
  ScheduleUpdateOptions,
  WeftErrorCode,
  WorkflowSummary,
} from '@lostgradient/weft';
import { HttpClientError, isWeftErrorCode } from '@lostgradient/weft/client';

import type { QueryKey } from '@tanstack/svelte-query';

import type { Fetcher } from '~/src/lib/bureau-client.ts';
import type { MissedFire, RunNowOutcome } from '~/src/lib/bureau-schedules.ts';
import { faultAdviceOf } from '~/src/lib/faults.ts';
import { outlivingFetch } from '~/src/lib/outliving-fetch.ts';

export function scheduleDetailQueryKey(id: string): QueryKey {
  return ['schedules', 'detail', id] as const;
}

export function scheduleRunHistoryQueryKey(id: string): QueryKey {
  return ['schedules', 'run-history', id] as const;
}

export function scheduleMissedQueryKey(id: string): QueryKey {
  return ['schedules', 'missed', id] as const;
}

/** How many runs the table reads: the newest. */
const SCHEDULE_RUN_HISTORY_LIMIT = 10;

/**
 * `GET /api/v1/workflows?scheduleId=…` (`weft.workflows.list`'s `scheduleId`
 * filter) — the schedule's most recently launched runs, newest first (the
 * operation's documented "engine default ordering" is `createdAt`
 * descending; verified against `weft/src/core/engine/listing.ts`). Added by
 * weft#759 ("Expose schedule run history", weft 0.13+) closing weft#735,
 * which this console filed after finding no way to query which workflow
 * runs a schedule had launched — see `schedule-runs.svelte` and
 * `schedule-last-fire.svelte`, which share this one read.
 */
export async function fetchScheduleRunHistory(
  client: { readonly operations: Pick<HttpClient['operations'], 'weft.workflows.list'> },
  scheduleId: string,
): Promise<PaginatedResult<WorkflowSummary>> {
  const page = await client.operations['weft.workflows.list']({
    scheduleId,
    limit: SCHEDULE_RUN_HISTORY_LIMIT,
  });
  return {
    ...page,
    items: page.items.map(({ tags, ...item }) => ({
      ...item,
      ...(tags === undefined ? {} : { tags: [...tags] }),
    })),
  };
}

function scheduleSummaryOf(
  schedule: Awaited<ReturnType<HttpClient['operations']['weft.schedules.get']>>,
): ScheduleSummary {
  const { skippedOccurrences, skipIdentities, ...rest } = schedule;
  return {
    ...rest,
    queuedRuns: schedule.queuedRuns.map((run) => ({ ...run })),
    ...(skippedOccurrences === undefined ? {} : { skippedOccurrences: [...skippedOccurrences] }),
    ...(skipIdentities === undefined ? {} : { skipIdentities: [...skipIdentities] }),
  };
}

/** `GET /api/v1/schedules` — page of schedule summaries. */
export async function fetchScheduleList(
  client: { readonly operations: Pick<HttpClient['operations'], 'weft.schedules.list'> },
  filter: ScheduleFilter,
  options?: { readonly signal: AbortSignal },
): Promise<PaginatedResult<ScheduleSummary>> {
  const page = await client.operations['weft.schedules.list'](filter, options);
  return { ...page, items: page.items.map(scheduleSummaryOf) };
}

/** `GET /api/v1/schedules/:id` — `null` when no schedule with that id exists. */
export async function fetchScheduleDetail(
  client: { readonly operations: Pick<HttpClient['operations'], 'weft.schedules.get'> },
  id: string,
): Promise<ScheduleSummary | null> {
  try {
    return scheduleSummaryOf(await client.operations['weft.schedules.get']({ scheduleId: id }));
  } catch (error) {
    if (error instanceof HttpClientError && error.status === 404) return null;
    throw error;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface CreateScheduleArgs {
  readonly workflowType: string;
  readonly input: unknown;
  readonly spec: ScheduleSpec;
  readonly description?: string;
  readonly overlap?: ScheduleOverlapPolicy;
  readonly backfill?: boolean;
  readonly jitter?: Duration;
  /** The IANA zone a cron `spec` is read in. Left out for an interval, which Weft refuses one for. */
  readonly timeZone?: string;
  readonly revisionPolicy?: ScheduleRevisionPolicy;
}

/** The one `HttpClient.schedule()` shape `createSchedule` needs — narrowed past the real (overloaded, generic-name-inferring) signature so a plain test fake can satisfy it. A real `HttpClient` satisfies this structurally: its richer `ClientScheduleHandle` return value is assignable to `{ id: string }`. */
export interface ScheduleCreateClient {
  schedule(
    workflowType: string,
    input: unknown,
    spec: ScheduleSpec,
    options?: ScheduleOptions,
  ): Promise<{ readonly id: string }>;
}

/** `POST /api/v1/schedules` (`weft.schedules.create`) — returns the created schedule's id. */
export async function createSchedule(
  client: ScheduleCreateClient,
  args: CreateScheduleArgs,
): Promise<{ id: string }> {
  const handle = await client.schedule(args.workflowType, args.input, args.spec, {
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.overlap !== undefined ? { overlap: args.overlap } : {}),
    ...(args.backfill !== undefined ? { backfill: args.backfill } : {}),
    ...(args.jitter !== undefined ? { jitter: args.jitter } : {}),
    ...(args.timeZone !== undefined ? { timeZone: args.timeZone } : {}),
    ...(args.revisionPolicy !== undefined ? { revisionPolicy: args.revisionPolicy } : {}),
  });
  return { id: handle.id };
}

/**
 * `PATCH /api/v1/schedules/:id` (`weft.schedules.update`).
 *
 * `options` is `ScheduleUpdateOptions` (`description | overlap | backfill |
 * jitter | timeZone | revisionPolicy`), forwarded as-is. Callers pass
 * `ScheduleFormState.toUpdateOptions()`, which already applies the
 * omit-when-unchanged rule to every key: `undefined` (or an absent key)
 * preserves the schedule's current value, and that matters most for
 * `revisionPolicy: 'pinned'`, which is never a no-op server-side — it always
 * re-captures the pin against whatever is active at that moment.
 */
export function updateScheduleSpec(
  client: Pick<HttpClient, 'updateSchedule'>,
  id: string,
  spec: ScheduleSpec,
  options?: ScheduleUpdateOptions,
): Promise<void> {
  return client.updateSchedule(id, spec, options);
}

export function pauseSchedule(
  client: Pick<HttpClient, 'pauseSchedule'>,
  id: string,
): Promise<void> {
  return client.pauseSchedule(id);
}

export function resumeSchedule(
  client: Pick<HttpClient, 'resumeSchedule'>,
  id: string,
): Promise<void> {
  return client.resumeSchedule(id);
}

export function cancelSchedule(
  client: Pick<HttpClient, 'cancelSchedule'>,
  id: string,
): Promise<void> {
  return client.cancelSchedule(id);
}

/** The engine operations a schedule's controls call, narrowed so a plain test fake can satisfy them. */
export interface ScheduleControlClient {
  readonly operations: {
    'weft.schedules.runnow': (input: {
      scheduleId: string;
    }) => Promise<
      | { readonly outcome: 'started'; readonly workflowId: string }
      | { readonly outcome: 'queued'; readonly workflowId: string }
      | { readonly outcome: 'skipped'; readonly blockingWorkflowId?: string }
    >;
    'weft.schedules.missed': (input: { scheduleId: string }) => Promise<{
      readonly missed: ReadonlyArray<{
        readonly occurrence: number;
        readonly reason: 'late' | 'dst-gap';
        readonly count: number;
        readonly recordedAt: number;
      }>;
    }>;
  };
}

/**
 * `POST /api/v1/schedules/:id/skip-next` ('weft.schedules.skipnext'): skips the run the caller
 * read, the next or any upcoming one after it. A fire moves neither the revision nor the status, so
 * the body names that run (`occurrence`, in milliseconds since the epoch, as the page showed it),
 * and the engine refuses the skip when it is no longer an upcoming run, as
 * `ScheduleOccurrenceNotNextError` (`isWeftFault(error, 'ScheduleOccurrenceNotNextError')`). It
 * answers `204` with no body, which the JSON-RPC operation client reads as an invalid response, so
 * this is the REST call, made with the client's own address and headers. A refusal is an
 * `HttpClientError`, as every other write of the client raises, carrying the `weftCode` the body
 * names.
 */
export function skipNextSchedule(
  client: Pick<HttpClient, 'baseUrl' | 'headers'>,
  id: string,
  occurrence: number,
): Promise<void> {
  return postOccurrence(client, id, 'skip-next', { occurrence });
}

/**
 * `POST /api/v1/schedules/:id/unskip` ('weft.schedules.unskip'): takes back the skip of the run the
 * caller read, so it starts after all. The engine refuses a run that has already passed as
 * `ScheduleOccurrenceNotNextError`, and changes nothing for one that is not skipped. With
 * `skipIdentity` only that skip is taken back, and a run another skip has is refused as
 * `ScheduleSkipChangedError`. The REST call, for the reason {@link skipNextSchedule} gives, sent so
 * that it arrives though the page is left before the answer.
 */
export function unskipSchedule(
  client: Pick<HttpClient, 'baseUrl' | 'headers'>,
  id: string,
  occurrence: number,
  skipIdentity?: string,
): Promise<void> {
  const named = { occurrence, ...(skipIdentity === undefined ? {} : { skipIdentity }) };
  return postOccurrence(client, id, 'unskip', named, outlivingFetch);
}

/** Posts the run `named` to one of a schedule's occurrence controls, raising a refusal as an `HttpClientError`. */
async function postOccurrence(
  client: Pick<HttpClient, 'baseUrl' | 'headers'>,
  id: string,
  control: 'skip-next' | 'unskip',
  named: { readonly occurrence: number; readonly skipIdentity?: string },
  send: Fetcher = fetch,
): Promise<void> {
  const response = await send(
    `${client.baseUrl}/v1/schedules/${encodeURIComponent(id)}/${control}`,
    {
      method: 'POST',
      headers: { ...client.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(named),
    },
  );
  if (response.ok) return;
  let message = response.statusText;
  let data: Record<string, unknown> | undefined;
  let weftCode: WeftErrorCode | undefined;
  try {
    const body: unknown = await response.json();
    if (isPlainObject(body)) {
      if (typeof body['error'] === 'string') message = body['error'];
      if (isWeftErrorCode(body['weftCode'])) weftCode = body['weftCode'];
      data = body;
    }
  } catch {
    // A body that is not JSON leaves the status text as the message.
  }
  throw new HttpClientError(response.status, message, {
    ...(weftCode === undefined ? {} : { weftCode }),
    ...(data === undefined ? {} : { data }),
    ...faultAdviceOf(data),
  });
}

/** `POST /api/v1/schedules/:id/run-now` (`weft.schedules.runnow`): one run now, under the schedule's overlap policy. */
export async function runNowSchedule(
  client: Pick<ScheduleControlClient, 'operations'>,
  id: string,
): Promise<RunNowOutcome> {
  const answer = await client.operations['weft.schedules.runnow']({ scheduleId: id });
  return answer.outcome === 'skipped'
    ? { outcome: 'skipped', blockingRunId: answer.blockingWorkflowId ?? null }
    : { outcome: answer.outcome, runId: answer.workflowId };
}

/** `GET /api/v1/schedules/:id/missed` (`weft.schedules.missed`): the fires the schedule missed, newest first. */
export async function listScheduleMissed(
  client: Pick<ScheduleControlClient, 'operations'>,
  id: string,
): Promise<readonly MissedFire[]> {
  const answer = await client.operations['weft.schedules.missed']({ scheduleId: id });
  return answer.missed.map(({ occurrence, reason, count, recordedAt }) => ({
    occurrence,
    reason,
    count,
    recordedAt,
  }));
}
