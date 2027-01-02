/**
 * COR-2532 — the explanation of a failed run is a pure function of the facts stored about it: one
 * sentence from a template per category and kind, a remediation per category, and the `interborough`
 * commands that read the run.
 */
import type { AgentRunErrorKind } from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';
import { readRunFailure } from './run-failure-read.ts';

import {
  classifyAgentRunFailure,
  explainRunFailure,
  RUN_FAILURE_CATEGORIES,
  type RunFailureFacts,
} from './run-failure-explanation.ts';

/** Every kind Operative names; a kind added there must be added here, so its clause is tested. */
const KINDS = [
  'load',
  'contract',
  'generate',
  'tool',
  'abort',
  'output',
  'policy',
] as const satisfies readonly AgentRunErrorKind[];

function factsOf(overrides: Partial<RunFailureFacts> = {}): RunFailureFacts {
  return {
    kind: 'agent',
    runId: 'run-1',
    category: 'application',
    code: 'UNKNOWN',
    errorKind: 'tool',
    step: { index: 2, label: 'charge-card' },
    workflowStep: null,
    tries: 3,
    verdicts: [],
    retryable: false,
    ...overrides,
  };
}

const summaryOf = (overrides: Partial<RunFailureFacts>): string =>
  explainRunFailure(factsOf(overrides)).summary;

describe('summary (AC3)', () => {
  it('is one sentence that names the step and the cause, for every category and every kind', () => {
    const summaries = new Set<string>();
    for (const category of [...RUN_FAILURE_CATEGORIES, null]) {
      for (const errorKind of [...KINDS, null, 'not-a-kind']) {
        const summary = summaryOf({
          category,
          errorKind,
          step: { index: 1, label: 'charge-card' },
        });
        expect([category, errorKind, summary.startsWith('The step “charge-card” failed ')]).toEqual(
          [category, errorKind, true],
        );
        expect(summary.endsWith('.')).toBe(true);
        expect(summary.slice(0, -1)).not.toContain('.');
        expect(summary).not.toContain('\n');
        summaries.add(summary);
      }
    }
    // Six causes by eight kind clauses (the seven kinds, and no clause for null or an unknown kind).
    expect(summaries.size).toBe(6 * (KINDS.length + 1));
  });

  it('gives each category its own clause, and an unclassified failure its own', () => {
    const clauses = [...RUN_FAILURE_CATEGORIES, null].map((category) =>
      summaryOf({ category, errorKind: null, step: { index: 0, label: 'step' } }),
    );
    expect(new Set(clauses).size).toBe(6);
    expect(clauses[1]).toBe('The step “step” failed because it ran past its deadline.');
    expect(clauses[5]).toBe('The step “step” failed for a reason that could not be classified.');
  });

  it('names the run when no step was recorded, and flattens a label to one line', () => {
    expect(summaryOf({ category: 'system', errorKind: null, step: null })).toBe(
      'The run failed because of a fault in the server, its storage or a worker.',
    );
    expect(
      summaryOf({
        category: 'timeout',
        errorKind: 'generate',
        step: { index: 0, label: 'two\nlines\t here' },
      }),
    ).toBe(
      'The step “two lines here” failed because it ran past its deadline while asking the model for a reply.',
    );
  });

  it('adds no clause for a kind it does not know', () => {
    expect(
      summaryOf({
        category: 'application',
        errorKind: 'constructor',
        step: { index: 0, label: 'x' },
      }),
    ).toBe('The step “x” failed because the code it ran raised an error.');
  });
});

describe('what a failed step is called', () => {
  const engineStep = { index: 3, label: 'agent' };
  const workflow = { kind: 'workflow', errorKind: null, step: engineStep } as const;
  const upstreamFailure = { source: 'github', status: 503 } as const;
  const called = (overrides: Partial<RunFailureFacts>) => {
    const { summary, step } = explainRunFailure(factsOf(overrides));
    return { summary, name: step?.name };
  };

  it('calls a workflow step by its title, on one line, with or without an upstream failure', () => {
    const workflowStep = { number: 2, title: 'Collect\nmerged changes' };
    expect(called({ ...workflow, workflowStep })).toEqual({
      summary: 'The step “Collect merged changes” failed because the code it ran raised an error.',
      name: 'Collect merged changes',
    });
    expect(called({ ...workflow, workflowStep, upstreamFailure }).summary).toBe(
      'The step “Collect merged changes” failed because GitHub returned HTTP 503.',
    );
  });

  it('calls an untitled workflow step by its number', () => {
    for (const title of [null, '  ']) {
      const workflowStep = { number: 2, title };
      expect(called({ ...workflow, workflowStep, upstreamFailure })).toEqual({
        summary: 'Step 2 failed because GitHub returned HTTP 503.',
        name: '2',
      });
    }
  });

  it('speaks of the run when only the engine’s label names the workflow step', () => {
    expect(called({ ...workflow, workflowStep: null })).toEqual({
      summary: 'The run failed because the code it ran raised an error.',
      name: null,
    });
  });

  it('calls an agent run’s tool by its name, and says a model step was asking the model', () => {
    expect(called({})).toEqual({
      summary:
        'The step “charge-card” failed because the code it ran raised an error while running a tool.',
      name: 'charge-card',
    });
    const step = { index: 0, label: 'model' };
    for (const errorKind of ['generate', null]) {
      expect(called({ step, errorKind, category: 'timeout' })).toEqual({
        summary:
          'The run failed because it ran past its deadline while asking the model for a reply.',
        name: 'Model request',
      });
    }
  });
});

describe('classifyAgentRunFailure', () => {
  it.each([
    ['timed-out', null, 'timeout'],
    ['deadline-exceeded', null, 'timeout'],
    ['owner-lost', null, 'system'],
    ['budget-exceeded', null, 'resource'],
    ['maximum-steps', null, 'resource'],
    ['error', 'tool', 'application'],
    ['error', null, 'application'],
    ['error', 'abort', 'cancellation'],
    ['tripwire', 'policy', 'application'],
    ['elicitation-denied', null, 'application'],
    ['something-new', 'tool', null],
    [null, 'tool', null],
  ] as const)('reads finish reason %s and kind %s as %s', (finishReason, errorKind, expected) => {
    expect(classifyAgentRunFailure({ finishReason, errorKind })).toBe(expected);
  });
});

describe('explainRunFailure', () => {
  it('uses only valid stored upstream facts and leaves old or invalid records generic', async () => {
    for (const upstreamFailure of [
      undefined,
      { source: 'github', status: 999 },
      { source: 'github', status: 503, message: '/secret' },
    ]) {
      const result = await readRunFailure(
        {
          runState: async () =>
            ({ status: 'failed', failureCategory: 'application', upstreamFailure }) as never,
          runTimeline: async () => [],
          revisionSteps: async () => undefined,
          workerReason: async () => undefined,
          runVerdicts: async () => [],
        },
        { kind: 'workflow' },
        'run-1',
        async () => false,
      );
      expect(result.outcome).toBe('explained');
      if (result.outcome !== 'explained') throw new Error('expected explanation');
      expect(result.explanation.summary).toContain('code it ran');
      expect(JSON.stringify(result.explanation)).not.toContain('/secret');
    }
  });
  it('explains explicitly stored upstream facts without including raw diagnostic text', () => {
    const answer = explainRunFailure(
      factsOf({ kind: 'workflow', upstreamFailure: { source: 'github', status: 503 } }),
    );
    expect(answer.summary).toContain('GitHub returned HTTP 503');
    expect(answer.remediation).toContain('check GitHub');
    expect(answer.remediation).not.toContain('code');
    expect(answer.summary).not.toContain('/Users/');
    expect(explainRunFailure(factsOf({ kind: 'workflow' })).summary).toContain('code it ran');
    const unauthorized = explainRunFailure(
      factsOf({ kind: 'workflow', upstreamFailure: { source: 'github', status: 401 } }),
    );
    expect(unauthorized.remediation).toContain('authorization');
    expect(unauthorized.remediation).not.toContain('Wait');
  });
  it('answers the same for the same facts (AC2)', () => {
    expect(explainRunFailure(factsOf())).toEqual(explainRunFailure(factsOf()));
  });

  it('carries the cause, the step, the tries and the verdicts as they are stored (AC1, AC4)', () => {
    const verdicts = [
      { name: 'pii', kind: 'tripwire', outcome: 'tripwire', step: 0 },
      { name: 'tone', kind: 'guardrail', outcome: 'warn', step: null },
    ] as const;
    const explanation = explainRunFailure(factsOf({ verdicts }));
    expect(explanation).toMatchObject({
      cause: { category: 'application', code: 'UNKNOWN', kind: 'tool' },
      step: { index: 2, label: 'charge-card', name: 'charge-card' },
      tries: 3,
      verdicts,
    });
    expect(Object.keys(explanation).toSorted()).toEqual(
      ['cause', 'nextCommands', 'remediation', 'step', 'summary', 'tries', 'verdicts'].toSorted(),
    );
  });

  it('has a remediation for every category, and says so for a tripwire', () => {
    const remediations = [...RUN_FAILURE_CATEGORIES, null].map(
      (category) => explainRunFailure(factsOf({ category })).remediation,
    );
    expect(new Set(remediations).size).toBe(6);
    const halted = explainRunFailure(
      factsOf({ verdicts: [{ name: 'pii', kind: 'tripwire', outcome: 'tripwire', step: 0 }] }),
    ).remediation;
    expect(halted).toContain('A guardrail halted this run');
    // Said to a person: no field name of the answer in code font.
    expect(halted).not.toContain('`');
    for (const remediation of remediations) expect(remediation).not.toContain('`');
    const warned = explainRunFailure(
      factsOf({ verdicts: [{ name: 'tone', kind: 'guardrail', outcome: 'warn', step: 0 }] }),
    ).remediation;
    expect(warned).not.toContain('halted');
  });
});

describe('a run that ended on its paired Worker (COR-3671)', () => {
  const ended = (code: string, changes: Partial<RunFailureFacts> = {}) => {
    const { summary, remediation, cause } = explainRunFailure(
      factsOf({
        kind: 'agent',
        category: 'application',
        errorKind: 'generate',
        code,
        step: { index: 0, label: 'model' },
        ...changes,
      }),
    );
    expect(cause.code).toBe(code);
    return [summary, remediation];
  };

  it('says its own cause and what to do next', () => {
    expect(ended('worker-wait-expired')).toEqual([
      'The run failed because its Worker was away for 10 minutes.',
      'Start the Worker on its computer, then run it again.',
    ]);
    expect(ended('worker-key-run')).toEqual([
      'The run failed because an API key started it, and only a person can use a paired Worker.',
      'Ask a signed-in person to start a new run.',
    ]);
    expect(ended('ambiguous')).toEqual([
      'The run failed because the answer to its request was lost.',
      'The request may have been billed. Check the provider’s usage before running it again.',
    ]);
  });

  it('is read from the run’s record, and only for a model step', async () => {
    const read = async (reason: string | undefined, label = 'model') => {
      const found = await readRunFailure(
        {
          runState: async () => undefined,
          runTimeline: async () => undefined,
          revisionSteps: async () => undefined,
          workerReason: async () => reason,
          runVerdicts: async () => [],
        },
        {
          kind: 'agent',
          task: {
            status: 'failed',
            finishReason: 'error',
            failure: {
              errorCode: 'UNKNOWN',
              errorKind: 'generate',
              step: { index: 0, label, attempt: 1 },
            },
          } as never,
        },
        'run-1',
        async () => false,
      );
      if (found.outcome !== 'explained') throw new Error(found.outcome);
      return [found.explanation.cause.code, found.explanation.summary];
    };
    expect(await read('worker-wait-expired')).toEqual([
      'worker-wait-expired',
      'The run failed because its Worker was away for 10 minutes.',
    ]);
    // Codes that share a text for everybody share an explanation too.
    for (const reason of ['worker-owner-unconfirmed', 'worker-not-paired', 'constructor'])
      expect(await read(reason)).toEqual([
        'worker-failed',
        'The run failed because its Worker gave no answer.',
      ]);
    for (const other of [await read(undefined), await read('ambiguous', 'lookup')])
      expect(other).toEqual(['UNKNOWN', expect.stringContaining('raised an error')]);
  });

  it('is told apart from a tool, a workflow or another code that only looks the same', () => {
    const [general] = ended('constructor');
    expect(general).toContain('because the code it ran raised an error');
    for (const changes of [
      { step: { index: 0, label: 'lookup' } },
      { step: null },
      { kind: 'workflow' as const },
    ])
      expect(ended('ambiguous', changes)[0]).toContain('because the code it ran raised an error');
  });
});

describe('nextCommands (AC5)', () => {
  it('reads a run with `runs get`, naming its kind', () => {
    expect(explainRunFailure(factsOf({ kind: 'agent' })).nextCommands).toEqual([
      'interborough runs get --kind task run-1',
    ]);
    expect(explainRunFailure(factsOf({ kind: 'workflow' })).nextCommands).toEqual([
      'interborough runs get --kind workflow run-1',
    ]);
  });

  it('quotes an identifier the shell would split or expand', () => {
    expect(explainRunFailure(factsOf({ runId: "it's a run; rm" })).nextCommands).toEqual([
      `interborough runs get --kind task 'it'\\''s a run; rm'`,
    ]);
  });

  it('adds `runs retry` for a workflow instance a retry accepts, and for no other run (COR-2533)', () => {
    expect(explainRunFailure(factsOf({ kind: 'workflow', retryable: true })).nextCommands).toEqual([
      'interborough runs get --kind workflow run-1',
      'interborough runs retry run-1',
    ]);
    expect(explainRunFailure(factsOf({ kind: 'workflow', retryable: false })).nextCommands).toEqual(
      ['interborough runs get --kind workflow run-1'],
    );
    // An agent run has nothing to retry in place, whatever the facts say.
    expect(explainRunFailure(factsOf({ kind: 'agent', retryable: true })).nextCommands).toEqual([
      'interborough runs get --kind task run-1',
    ]);
  });

  it('quotes the identifier in the retry command too (COR-2533)', () => {
    expect(
      explainRunFailure(factsOf({ kind: 'workflow', retryable: true, runId: "it's a run; rm" }))
        .nextCommands[1],
    ).toBe(`interborough runs retry 'it'\\''s a run; rm'`);
  });
});
