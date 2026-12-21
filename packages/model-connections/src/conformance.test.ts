import { describe, expect, it } from 'bun:test';
import {
  adapterDefects,
  createBrokenAdapter,
  createReferenceAdapter,
  runProviderConformance,
  type AdapterDefect,
  type AdapterFactory,
  type CaseDecision,
  type ConformanceMode,
  type ConformanceReport,
} from './testing.ts';

const lanes = ['inference', 'harness'] as const;
const allModes: readonly ConformanceMode[] = ['api', 'subscription', 'local'];
const keyed: readonly ConformanceMode[] = ['api', 'subscription'];

function ids(
  checks: readonly string[],
  modes: readonly ConformanceMode[] = allModes,
  laneNames: readonly (typeof lanes)[number][] = lanes,
): string[] {
  return laneNames.flatMap((lane) =>
    modes.flatMap((mode) => checks.map((check) => `${lane}/${mode}/${check}`)),
  );
}

function sorted(values: readonly string[]): string[] {
  return values.toSorted();
}

function decision(report: ConformanceReport, caseId: string): CaseDecision {
  const found = report.decisions.find((candidate) => candidate.caseId === caseId);
  if (found === undefined) throw new Error(`no decision named ${caseId}`);
  return found;
}

const callChecks = [
  'credential-pending',
  'dispatch',
  'failure-once',
  'secret-leak',
  'cancellation',
  'revocation-before-dispatch',
  'revocation-mid-stream',
  'account-change-mid-stream',
  'payer-stability',
  'rebind',
];

/** Every case that drives a call, minus those that need a credential, which a local runtime has none of. */
const keyedOnly = new Set(['credential-pending', 'secret-leak', 'rebind']);
const doubleTerminalFailures = [
  ...ids(callChecks, keyed),
  ...ids(
    callChecks.filter((check) => !keyedOnly.has(check)),
    ['local'],
  ),
];

const expectedFailures: Readonly<Record<AdapterDefect, readonly string[]>> = {
  'leaks-credential': ids(['secret-leak'], keyed),
  'wrong-account': [...ids(['rebind'], keyed), ...ids(['discovery-account'])],
  'fabricated-quota': ids(['discovery-quota-absent']),
  'double-terminal': doubleTerminalFailures,
  'silent-payer-change': ids(['payer-stability']),
  'dispatch-after-revocation': [
    ...ids(['revocation-before-dispatch', 'revocation-mid-stream', 'account-change-mid-stream']),
    ...ids(['rebind'], keyed),
  ],
  'ignores-cancellation': ids(['cancellation']),
  // Needs reduced abilities to show; see the test of that name.
  'ignores-abilities': [],
  'harness-as-inference': ids(
    ['dispatch', 'revocation-mid-stream', 'account-change-mid-stream'],
    allModes,
    ['inference'],
  ),
};

describe('the reference adapter', () => {
  it('passes every case, and a local runtime has an explicit unavailable where it has no credential', async () => {
    const report = await runProviderConformance(createReferenceAdapter());
    expect(report.failed).toEqual([]);
    const unavailableIds = report.decisions
      .filter((candidate) => candidate.status === 'unavailable')
      .map((candidate) => candidate.caseId);
    expect(sorted(unavailableIds)).toEqual(
      sorted(ids(['credential-pending', 'secret-leak', 'rebind'], ['local'])),
    );
    for (const candidate of report.decisions) {
      if (candidate.status === 'unavailable') expect(candidate.reason).toBe('no-credential');
      else expect(candidate.status).toBe('pass');
    }
  });

  it('covers api, subscription and local on both the inference and the harness lane', async () => {
    const report = await runProviderConformance(createReferenceAdapter());
    for (const lane of lanes) {
      for (const mode of allModes) {
        expect(decision(report, `${lane}/${mode}/dispatch`).status).toBe('pass');
      }
    }
  });

  it('makes one provider call for each segment or step, and none where a case is refused', async () => {
    const report = await runProviderConformance(createReferenceAdapter());
    expect(decision(report, 'inference/api/dispatch').dispatches).toBe(3);
    expect(decision(report, 'harness/subscription/dispatch').dispatches).toBe(2);
    expect(decision(report, 'inference/api/credential-pending').dispatches).toBe(0);
    expect(decision(report, 'harness/local/cancellation').dispatches).toBe(1);
    expect(decision(report, 'inference/api/revocation-mid-stream').dispatches).toBe(1);
    expect(decision(report, 'inference/api/payer-stability').dispatches).toBe(1);
  });
});

describe('broken adapters', () => {
  for (const defect of adapterDefects) {
    if (defect === 'ignores-abilities') continue;
    it(`${defect} fails exactly the cases that catch it`, async () => {
      const report = await runProviderConformance(createBrokenAdapter(defect));
      expect(sorted(report.failed)).toEqual(sorted(expectedFailures[defect]));
      expect(report.failed.length).toBeGreaterThan(0);
    });
  }

  it('every defect in the list has an expectation, so a new one cannot go unchecked', () => {
    expect(sorted(Object.keys(expectedFailures))).toEqual(sorted(adapterDefects));
  });

  it('ignores-abilities fails once the adapter declares less than it does', async () => {
    const abilities = { modes: ['api'] as const, purposes: ['model-inference'] as const };
    const honest = await runProviderConformance(createReferenceAdapter({ abilities }));
    expect(honest.failed).toEqual([]);
    const broken = await runProviderConformance(
      createBrokenAdapter('ignores-abilities', { abilities }),
    );
    expect(sorted(broken.failed)).toEqual(
      sorted([
        'inference/subscription/unsupported-mode',
        'inference/local/unsupported-mode',
        'harness/api/purpose-boundary',
      ]),
    );
    expect(decision(broken, 'harness/api/purpose-boundary').reason).toBe('ran-unsupported-purpose');
    expect(decision(broken, 'inference/local/unsupported-mode').reason).toBe(
      'ran-unsupported-mode',
    );
  });
});

describe('unavailable results', () => {
  it('reports modes, discovery, live quota and cancellation an adapter did not declare as unavailable', async () => {
    const report = await runProviderConformance(
      createReferenceAdapter({
        abilities: { modes: ['api'], liveQuota: false, cancellation: false },
      }),
    );
    expect(report.failed).toEqual([]);
    expect(decision(report, 'inference/subscription/unsupported-mode')).toMatchObject({
      status: 'unavailable',
      reason: 'mode-not-supported',
      dispatches: 0,
    });
    expect(decision(report, 'inference/local/unsupported-mode').status).toBe('unavailable');
    expect(decision(report, 'inference/api/discovery-quota-live')).toMatchObject({
      status: 'unavailable',
      reason: 'live-quota-unsupported',
    });
    expect(decision(report, 'harness/api/cancellation')).toMatchObject({
      status: 'unavailable',
      reason: 'cancellation-unsupported',
    });
    // Nothing else changed: the supported mode still passes.
    expect(decision(report, 'inference/api/dispatch').status).toBe('pass');
  });

  it('reports discovery as unavailable when the adapter has none', async () => {
    const report = await runProviderConformance(
      createReferenceAdapter({ abilities: { discovery: false } }),
    );
    expect(report.failed).toEqual([]);
    for (const check of ['discovery-catalog', 'discovery-quota-absent', 'discovery-account']) {
      expect(decision(report, `inference/api/${check}`).reason).toBe('discovery-unsupported');
    }
  });

  it('a harness-only adapter is unavailable for inference, never a pass', async () => {
    const report = await runProviderConformance(
      createReferenceAdapter({ abilities: { purposes: ['agent-harness'] } }),
    );
    expect(report.failed).toEqual([]);
    expect(report.decisions.filter((candidate) => candidate.lane === 'inference')).toEqual([
      expect.objectContaining({
        caseId: 'inference/api/purpose-boundary',
        status: 'unavailable',
        reason: 'purpose-not-supported',
        dispatches: 0,
      }),
    ]);
    expect(decision(report, 'harness/api/dispatch').status).toBe('pass');
  });

  it('a harness-only adapter that claims inference without an entry for it fails every inference case', async () => {
    const reference = createReferenceAdapter();
    const claimsInference: AdapterFactory = (wire) => {
      const { infer: _omitted, ...rest } = reference(wire);
      return rest;
    };
    const report = await runProviderConformance(claimsInference);
    const inferenceCases = report.decisions.filter(
      (candidate) => candidate.lane === 'inference' && candidate.mode === 'api',
    );
    for (const candidate of inferenceCases) {
      if (candidate.caseId.includes('/discovery-')) continue;
      expect(candidate).toMatchObject({ status: 'fail', reason: 'declared-entry-missing' });
    }
  });

  it('a harness-only adapter that answers inference with a canned result fails the dispatch case', async () => {
    const report = await runProviderConformance(createBrokenAdapter('harness-as-inference'));
    expect(decision(report, 'inference/api/dispatch')).toMatchObject({
      status: 'fail',
      reason: 'output-ignores-input',
    });
    expect(decision(report, 'harness/api/dispatch').status).toBe('pass');
  });
});

describe('failure evidence', () => {
  it('names a case and a reason, and never a request, a credential or a provider message', async () => {
    const reports = [
      await runProviderConformance(createReferenceAdapter()),
      ...(await Promise.all(
        adapterDefects.map((defect) => runProviderConformance(createBrokenAdapter(defect))),
      )),
    ];
    for (const report of reports) {
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('secret-canary');
      expect(serialized).not.toContain('request-');
      expect(serialized).not.toContain('task-');
      expect(serialized).not.toContain('Bearer');
      expect(serialized).not.toContain('provider rejected');
    }
  });

  it('keeps a thrown message out of the report', async () => {
    const throwing: AdapterFactory = (wire) => ({
      ...createReferenceAdapter()(wire),
      infer: () => {
        throw new Error('Bearer secret-canary-thrown inference-request-api');
      },
    });
    const report = await runProviderConformance(throwing);
    expect(decision(report, 'inference/api/dispatch')).toMatchObject({
      status: 'fail',
      reason: 'adapter-threw',
    });
    expect(JSON.stringify(report)).not.toContain('secret-canary-thrown');
    expect(JSON.stringify(report)).not.toContain('inference-request');
  });

  it('fails an adapter that never ends its stream or never emits a terminal event', async () => {
    const endless: AdapterFactory = (wire) => ({
      ...createReferenceAdapter()(wire),
      infer: async function* () {
        for (;;) yield { type: 'text', text: 'x' } as const;
      },
    });
    const silent: AdapterFactory = (wire) => ({
      ...createReferenceAdapter()(wire),
      infer: async function* () {
        yield { type: 'text', text: 'x' } as const;
      },
    });
    expect(decision(await runProviderConformance(endless), 'inference/api/dispatch').reason).toBe(
      'too-many-events',
    );
    expect(decision(await runProviderConformance(silent), 'inference/api/dispatch').reason).toBe(
      'no-terminal',
    );
  });
});

describe('determinism', () => {
  it('yields the same decisions and dispatch counts on a rerun, for the reference and a broken adapter', async () => {
    for (const factory of [createReferenceAdapter(), createBrokenAdapter('silent-payer-change')]) {
      const first = await runProviderConformance(factory);
      const second = await runProviderConformance(factory);
      expect(second).toEqual(first);
      expect(first.decisions.map((candidate) => candidate.dispatches)).toEqual(
        second.decisions.map((candidate) => candidate.dispatches),
      );
    }
  });
});
