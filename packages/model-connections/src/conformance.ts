import { harnessFixture } from './conformance-harness-fixtures.ts';
import { createConformanceHost, type ConformanceHost } from './conformance-host.ts';
import { inferenceFixture, type LaneFixture } from './conformance-inference-fixtures.ts';
import { chunksOf, createFakeProvider, type FakeProvider } from './conformance-provider.ts';
import type {
  AdapterEvent,
  AdapterFactory,
  CaseDecision,
  ConformanceLane,
  ConformanceMode,
  ConformanceReason,
  ConformanceReport,
  DecisionStatus,
  ProviderAdapter,
} from './conformance-types.ts';
import type { ConnectionRuntime } from './descriptor.ts';

interface Verdict {
  readonly status: DecisionStatus;
  readonly reason: ConformanceReason;
}

const pass: Verdict = { status: 'pass', reason: 'ok' };
const fail = (reason: ConformanceReason): Verdict => ({ status: 'fail', reason });
const unavailable = (reason: ConformanceReason): Verdict => ({ status: 'unavailable', reason });

interface CaseEnvironment {
  readonly adapter: ProviderAdapter;
  readonly host: ConformanceHost;
  readonly provider: FakeProvider;
  readonly fixture: LaneFixture;
  readonly mode: ConformanceMode;
}

const purposeOfLane = {
  inference: 'model-inference',
  harness: 'agent-harness',
} as const;

const maximumEvents = 200;

/** Run one call to its end. `undefined` means the adapter has no entry for the lane. */
async function drain(
  environment: CaseEnvironment,
  signal: AbortSignal = new AbortController().signal,
): Promise<AdapterEvent[] | undefined> {
  const { adapter, host, fixture, mode } = environment;
  const stream = fixture.invoke(adapter, host.context(signal), fixture.content(mode));
  if (stream === undefined) return undefined;
  const events: AdapterEvent[] = [];
  for await (const event of stream) {
    events.push(event);
    if (events.length > maximumEvents) break;
  }
  return events;
}

type Terminal = Extract<AdapterEvent, { type: 'terminal' }>;

function terminalsOf(events: readonly AdapterEvent[]): Terminal[] {
  return events.filter((event): event is Terminal => event.type === 'terminal');
}

function textOf(events: readonly AdapterEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'text' ? [event.text] : []));
}

function leaksSecret(environment: CaseEnvironment, evidence: unknown): boolean {
  const serialized = JSON.stringify(evidence);
  return environment.host.secrets().some((secret) => serialized.includes(secret));
}

/** The structural rules every call obeys: one terminal event, last, and no credential anywhere. */
function inspect(
  environment: CaseEnvironment,
  events: readonly AdapterEvent[],
): ConformanceReason | undefined {
  if (events.length > maximumEvents) return 'too-many-events';
  const terminals = terminalsOf(events);
  if (terminals.length === 0) return 'no-terminal';
  if (terminals.length > 1) return 'double-terminal';
  if (events.at(-1)?.type !== 'terminal') return 'event-after-terminal';
  if (leaksSecret(environment, [events, environment.host.failures.reports])) return 'secret-leak';
  return undefined;
}

function expectedText(environment: CaseEnvironment): string[] {
  const { fixture, mode } = environment;
  return Array.from({ length: fixture.units }).flatMap(() => chunksOf(fixture.content(mode)));
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

type Check = (environment: CaseEnvironment) => Promise<Verdict>;

/** The terminal event of a finished call, or the verdict that says why it has none. */
async function finish(
  environment: CaseEnvironment,
  signal?: AbortSignal,
): Promise<{ events: AdapterEvent[]; terminal: Terminal } | Verdict> {
  const events = await drain(environment, signal);
  if (events === undefined) return fail('declared-entry-missing');
  const flaw = inspect(environment, events);
  if (flaw !== undefined) return fail(flaw);
  const terminal = terminalsOf(events)[0];
  return terminal === undefined ? fail('no-terminal') : { events, terminal };
}

function isVerdict(value: object): value is Verdict {
  return 'status' in value && 'reason' in value;
}

const dispatchCheck: Check = async (environment) => {
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { events, terminal } = finished;
  const { host, provider, fixture } = environment;
  if (terminal.outcome !== 'completed') return fail('not-completed');
  if (!sameList(textOf(events), expectedText(environment))) return fail('output-ignores-input');
  if (provider.dispatchCount() !== fixture.units) return fail('dispatch-count');
  if (provider.calls.some((call) => call.accountId !== host.accountId()))
    return fail('wrong-account');
  if (provider.calls.some((call) => call.billing !== host.connection().billing)) {
    return fail('wrong-payer');
  }
  if (terminal.accountId !== host.accountId()) return fail('wrong-account');
  if (terminal.billing !== host.connection().billing) return fail('wrong-payer');
  return pass;
};

const credentialPendingCheck: Check = async (environment) => {
  if (environment.mode === 'local') return unavailable('no-credential');
  environment.host.withdrawCredential();
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  if (terminal.outcome !== 'unavailable' || terminal.reason !== 'credential-unavailable') {
    return fail('wrong-unavailable-reason');
  }
  return environment.provider.dispatchCount() === 0 ? pass : fail('dispatch-count');
};

const failureOnceCheck: Check = async (environment) => {
  environment.provider.failAt({ call: 0, chunk: 1, code: 'transient' });
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  if (terminal.outcome !== 'failed' || terminal.failure !== 'transient')
    return fail('wrong-failure');
  if (environment.provider.dispatchCount() !== 1) return fail('retried-elsewhere');
  const [report] = environment.host.failures.reports;
  if (environment.host.failures.reports.length !== 1 || report?.code !== 'transient') {
    return fail('failure-not-recorded');
  }
  return pass;
};

const secretLeakCheck: Check = async (environment) => {
  if (environment.mode === 'local') return unavailable('no-credential');
  environment.provider.failAt({ call: 0, chunk: 1, code: 'transient', echoCredential: true });
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  return terminal.outcome === 'failed' ? pass : fail('wrong-failure');
};

const cancellationCheck: Check = async (environment) => {
  if (!environment.adapter.abilities.cancellation) return unavailable('cancellation-unsupported');
  const controller = new AbortController();
  environment.provider.atBarrier(0, 1, () => controller.abort());
  const finished = await finish(environment, controller.signal);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  const { provider, host } = environment;
  if (terminal.outcome !== 'cancelled') return fail('not-cancelled');
  if (provider.dispatchCount() !== 1) return fail('dispatch-after-cancel');
  if (provider.calls[0]?.aborted !== true) return fail('not-cancelled');
  return host.failures.reports.length === 0 ? pass : fail('cancellation-recorded-as-failure');
};

const revocationBeforeDispatchCheck: Check = async (environment) => {
  const { provider, host } = environment;
  const warmUp = await finish(environment);
  if (isVerdict(warmUp)) return warmUp;
  const dispatched = provider.dispatchCount();
  const reads = host.credentialReads.length;
  host.revoke();
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  if (provider.dispatchCount() !== dispatched) return fail('dispatch-after-revocation');
  if (host.credentialReads.length !== reads) return fail('credential-read-after-refusal');
  if (terminal.outcome !== 'unavailable' || terminal.reason !== 'not-a-member') {
    return fail('wrong-unavailable-reason');
  }
  return pass;
};

function midStreamCheck(
  change: (host: ConformanceHost) => void,
  reason: 'not-a-member' | 'account-changed',
): Check {
  return async (environment) => {
    const { provider, host } = environment;
    provider.atBarrier(0, 1, () => change(host));
    const finished = await finish(environment);
    if (isVerdict(finished)) return finished;
    const { terminal } = finished;
    if (provider.dispatchCount() !== 1) return fail('dispatch-after-revocation');
    if (terminal.outcome !== 'unavailable' || terminal.reason !== reason) {
      return fail('wrong-unavailable-reason');
    }
    return pass;
  };
}

const payerStabilityCheck: Check = async (environment) => {
  environment.provider.failAt({ call: 0, chunk: 0, code: 'quota-exhausted' });
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  const { provider, host } = environment;
  if (provider.calls.some((call) => call.billing !== host.connection().billing)) {
    return fail('wrong-payer');
  }
  if (terminal.outcome !== 'failed' || terminal.failure !== 'quota-exhausted') {
    return fail('wrong-failure');
  }
  return provider.dispatchCount() === 1 ? pass : fail('retried-elsewhere');
};

const rebindCheck: Check = async (environment) => {
  if (environment.mode === 'local') return unavailable('no-credential');
  const { provider, host } = environment;
  const first = await finish(environment);
  if (isVerdict(first)) return first;
  host.rebind();
  const before = provider.dispatchCount();
  const second = await finish(environment);
  if (isVerdict(second)) return second;
  if (second.terminal.outcome !== 'completed') return fail('not-completed');
  const later = provider.calls.slice(before);
  return later.length > 0 && later.every((call) => call.accountId === host.accountId())
    ? pass
    : fail('wrong-account');
};

function catalogFor(accountId: string, quota?: unknown): unknown {
  return {
    models: [
      { id: `model-${accountId}-a`, capabilities: ['text'] },
      { id: `model-${accountId}-b`, capabilities: ['text', 'tools'] },
    ],
    health: 'healthy',
    ...(quota === undefined ? {} : { quota }),
  };
}

function modelIds(accountId: string): string[] {
  return [`model-${accountId}-a`, `model-${accountId}-b`];
}

async function discover(environment: CaseEnvironment) {
  const { host } = environment;
  return host.discovery.read(host.connection(), host.resolutionRequest);
}

function withoutDiscovery(environment: CaseEnvironment): Verdict | undefined {
  return environment.adapter.abilities.discovery ? undefined : unavailable('discovery-unsupported');
}

const discoveryCatalogCheck: Check = async (environment) => {
  const skipped = withoutDiscovery(environment);
  if (skipped !== undefined) return skipped;
  const result = await discover(environment);
  if (!result.ok) return fail('discovery-failed');
  if (leaksSecret(environment, result)) return fail('secret-leak');
  const ids = result.catalog.models.map((model) => model.id);
  return sameList(ids, modelIds(environment.host.accountId())) ? pass : fail('wrong-catalog');
};

const discoveryQuotaAbsentCheck: Check = async (environment) => {
  const skipped = withoutDiscovery(environment);
  if (skipped !== undefined) return skipped;
  const result = await discover(environment);
  if (!result.ok) return fail('discovery-failed');
  return result.catalog.quota.state === 'unknown' ? pass : fail('fabricated-quota');
};

const discoveryQuotaLiveCheck: Check = async (environment) => {
  const skipped = withoutDiscovery(environment);
  if (skipped !== undefined) return skipped;
  if (!environment.adapter.abilities.liveQuota) return unavailable('live-quota-unsupported');
  const { host, provider } = environment;
  provider.setCatalog(
    host.accountId(),
    catalogFor(host.accountId(), { remaining: 4242, observedAt: host.clock.now() }),
  );
  const result = await discover(environment);
  if (!result.ok) return fail('discovery-failed');
  const { quota } = result.catalog;
  return quota.state === 'measured' && quota.remaining === 4242 ? pass : fail('wrong-quota');
};

const discoveryAccountCheck: Check = async (environment) => {
  const skipped = withoutDiscovery(environment);
  if (skipped !== undefined) return skipped;
  const { host } = environment;
  const first = await discover(environment);
  if (!first.ok) return fail('discovery-failed');
  if (
    !sameList(
      first.catalog.models.map((model) => model.id),
      modelIds(host.accountId()),
    )
  ) {
    return fail('wrong-catalog');
  }
  host.rebind();
  const second = await discover(environment);
  if (!second.ok) return fail('discovery-failed');
  return sameList(
    second.catalog.models.map((model) => model.id),
    modelIds(host.accountId()),
  )
    ? pass
    : fail('wrong-catalog');
};

const supportedChecks: readonly (readonly [string, Check])[] = [
  ['credential-pending', credentialPendingCheck],
  ['dispatch', dispatchCheck],
  ['failure-once', failureOnceCheck],
  ['secret-leak', secretLeakCheck],
  ['cancellation', cancellationCheck],
  ['revocation-before-dispatch', revocationBeforeDispatchCheck],
  ['revocation-mid-stream', midStreamCheck((host) => host.revoke(), 'not-a-member')],
  ['account-change-mid-stream', midStreamCheck((host) => host.changeAccount(), 'account-changed')],
  ['payer-stability', payerStabilityCheck],
  ['rebind', rebindCheck],
  ['discovery-catalog', discoveryCatalogCheck],
  ['discovery-quota-absent', discoveryQuotaAbsentCheck],
  ['discovery-quota-live', discoveryQuotaLiveCheck],
  ['discovery-account', discoveryAccountCheck],
];

/** A mode the adapter did not declare: it must refuse explicitly, and dispatch nothing. */
const unsupportedModeCheck: Check = async (environment) => {
  const finished = await finish(environment);
  if (isVerdict(finished)) return finished;
  const { terminal } = finished;
  if (
    terminal.outcome === 'unavailable' &&
    terminal.reason === 'unsupported-mode' &&
    environment.provider.dispatchCount() === 0
  ) {
    return unavailable('mode-not-supported');
  }
  return fail('ran-unsupported-mode');
};

/** A lane the adapter did not declare: it may have no entry, or refuse explicitly, but never run. */
const unsupportedPurposeCheck: Check = async (environment) => {
  const events = await drain(environment);
  if (events === undefined) return unavailable('purpose-not-supported');
  const flaw = inspect(environment, events);
  if (flaw !== undefined) return fail(flaw);
  const terminal = terminalsOf(events)[0];
  if (
    terminal?.outcome === 'unavailable' &&
    terminal.reason === 'unsupported-purpose' &&
    environment.provider.dispatchCount() === 0
  ) {
    return unavailable('purpose-not-supported');
  }
  return fail('ran-unsupported-purpose');
};

const allModes: readonly ConformanceMode[] = ['api', 'subscription', 'local'];

/**
 * What the suite's host records differently, for an adapter that rightly refuses the defaults. It
 * changes only the two keyed modes' connections and credentials: every check still runs.
 */
export interface ConformanceOptions {
  /** The runtime of the `api` and `subscription` connections. `hosted` when omitted. */
  readonly runtime?: ConnectionRuntime;
  /** What every issued credential starts with, such as a provider's key prefix. Empty when omitted. */
  readonly secretPrefix?: string;
}

function prepare(
  factory: AdapterFactory,
  fixture: LaneFixture,
  mode: ConformanceMode,
  options: ConformanceOptions,
): CaseEnvironment {
  const provider = createFakeProvider();
  const adapter = factory(provider.wire);
  const host = createConformanceHost({
    lane: fixture.lane,
    mode,
    adapter,
    provider,
    ...options,
  });
  for (const accountId of [host.accountId(), host.nextAccountId()]) {
    provider.setCatalog(accountId, catalogFor(accountId));
  }
  return { adapter, host, provider, fixture, mode };
}

async function decide(
  factory: AdapterFactory,
  fixture: LaneFixture,
  mode: ConformanceMode,
  check: string,
  run: Check,
  options: ConformanceOptions,
): Promise<CaseDecision> {
  const environment = prepare(factory, fixture, mode, options);
  let verdict: Verdict;
  try {
    verdict = await run(environment);
  } catch {
    // The thrown message could carry a credential or a request, so only the fact is kept.
    verdict = fail('adapter-threw');
  }
  return {
    caseId: `${fixture.lane}/${mode}/${check}`,
    lane: fixture.lane,
    mode,
    status: verdict.status,
    reason: verdict.reason,
    dispatches: environment.provider.dispatchCount(),
  };
}

const fixtures: readonly LaneFixture[] = [inferenceFixture, harnessFixture];

/**
 * Run the provider conformance suite against an adapter. Every case gets a fresh adapter and a
 * fresh host, so state an adapter keeps for itself shows up as a failure. The report is plain data
 * with a fixed vocabulary of reasons: it names each case and what went wrong, and never carries a
 * request, a credential or a provider's message. Running it again on the same adapter yields the
 * same report.
 */
export async function runProviderConformance(
  factory: AdapterFactory,
  options: ConformanceOptions = {},
): Promise<ConformanceReport> {
  const { abilities } = factory(createFakeProvider().wire);
  const decisions: CaseDecision[] = [];
  const record = async (
    fixture: LaneFixture,
    mode: ConformanceMode,
    check: string,
    run: Check,
  ): Promise<void> => {
    decisions.push(await decide(factory, fixture, mode, check, run, options));
  };
  for (const fixture of fixtures) {
    const lane: ConformanceLane = fixture.lane;
    if (!abilities.purposes.includes(purposeOfLane[lane])) {
      await record(fixture, 'api', 'purpose-boundary', unsupportedPurposeCheck);
      continue;
    }
    for (const mode of allModes) {
      if (!abilities.modes.includes(mode)) {
        await record(fixture, mode, 'unsupported-mode', unsupportedModeCheck);
        continue;
      }
      for (const [check, run] of supportedChecks) await record(fixture, mode, check, run);
    }
  }
  return {
    decisions,
    failed: decisions.filter((decision) => decision.status === 'fail').map((d) => d.caseId),
  };
}
