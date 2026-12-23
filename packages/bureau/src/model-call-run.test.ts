/**
 * COR-3235 — a model call that is not one of a run's steps still says which run it is for, so a
 * host that judges a call by who shaped its run can judge it: a compaction's summary, a goal's
 * judge, a scorer's decision and the `decide` tool.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createActiveRun,
  type GenerateContext,
  type GenerateFunction,
  hasDefinitionResolver,
  OPERATIVE_RESOLVE_RUN_OPTIONS,
} from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Conversation } from 'conversationalist';
import { afterEach, describe, expect, it } from 'bun:test';

import type { AgentDefinitions } from './agent-catalog';
import type { Bureau } from './bureau-types/facade';
import { createBureau } from './create-bureau';
import { validatorFileDirectory } from './sources/validator-file-directory';
import {
  agentFileText,
  KNOWN_MODEL,
  OTHER_MODEL,
} from './testing/agent-file-fixtures.test-support';
import { startFileBureau, type FileBureauHarness } from './testing/agent-file-bureau.test-support';
import {
  answering,
  goalRequest,
  pollUntil,
  TERMINAL_STATUSES,
  workerAgent,
} from './testing/goal-fixtures.test-support';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';
import { parseValidatorFile } from './validator-file';

const bureaus: Bureau[] = [];
const directories: string[] = [];
const harnesses: FileBureauHarness[] = [];
afterEach(async () => {
  for (const bureau of bureaus.splice(0)) await bureau.dispose();
  for (const harness of harnesses.splice(0)) await harness.dispose();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const LONG_INPUT = 'The customer asks about order twelve. '.repeat(120);
const LONG_INPUT_TOKENS = (() => {
  const probe = new Conversation();
  probe.appendUserMessage(LONG_INPUT);
  return probe.estimateTokens();
})();
/** The default catalog with the agent's model given a window the long input fills past half. */
const ROWS = createVendorCatalog().descriptors.map((row) =>
  row.provider === 'anthropic' && row.model === 'claude-opus-5-5'
    ? { ...row, contextWindowTokens: Math.floor(LONG_INPUT_TOKENS / 0.7) }
    : row,
);

const done = { content: 'done', toolCalls: [] };

/** Asks for a tool twice then answers, so there are earlier messages to summarize. */
function working(): GenerateFunction {
  return async ({ step }) =>
    step >= 2
      ? done
      : {
          content: '',
          toolCalls: [{ id: `call-${step}`, name: 'lookup-order', arguments: {} }],
        };
}

/** A Bureau with one compacting file agent, whose summarizer answers as `summarize` does. */
async function compactingBureau(summarize: GenerateFunction) {
  const harness = await startFileBureau({
    overrides: {
      models: {
        catalog: ROWS,
        generate: (row) => (row.model === 'claude-opus-5' ? summarize : working()),
      },
    },
  });
  harnesses.push(harness);
  await harness.put(
    'compactor.md',
    agentFileText({
      name: 'Compactor',
      model: KNOWN_MODEL,
      tools: '[lookup-order]',
      compaction: '{enabled: true, thresholdPercent: 50}',
    }),
  );
  const { revision } = await harness.bureau.settings.get();
  await harness.bureau.settings.update(
    { 'context.summarizerModel': OTHER_MODEL },
    { expectedRevision: revision },
  );
  await harness.bureau.agents.refresh();
  await waitUntil(() =>
    harness.bureau.agents
      .list()
      .some((listing) => listing.id === 'compactor' && listing.state === 'ready'),
  );
  return harness.bureau;
}

function recording(asked: (string | undefined)[]): GenerateFunction {
  return async (context: GenerateContext) => {
    asked.push(context.runId);
    return { content: 'SUMMARY', toolCalls: [] };
  };
}

/** A refusal of who asked, as a host's eligibility policy reports it. */
function refusal(explanation: string): GenerateFunction {
  return async () => {
    throw Object.assign(new Error('You cannot use this.'), { explanation });
  };
}

/** The IDs a summary was asked for, without the repeats of a run that compacts more than once. */
const distinct = (asked: readonly (string | undefined)[]) => [...new Set(asked)];

describe('a compaction’s summary', () => {
  it('is asked for the task’s own run', async () => {
    const asked: (string | undefined)[] = [];
    const bureau = await compactingBureau(recording(asked));

    const run = await bureau.tasks.start('compactor', LONG_INPUT);
    await run.result();

    expect(distinct(asked)).toEqual([run.id]);
  });

  it('is asked for the run of an agent started directly, as a child is', async () => {
    const asked: (string | undefined)[] = [];
    const bureau = await compactingBureau(recording(asked));

    await bureau.agents.find('compactor')!.run(LONG_INPUT, { runId: 'run-direct' }).result();

    expect(distinct(asked)).toEqual(['run-direct']);
  });

  it('is asked for the run whose options were resolved, as a durable run’s are', async () => {
    const asked: (string | undefined)[] = [];
    const bureau = await compactingBureau(recording(asked));
    const agent = bureau.agents.find('compactor')!;

    if (!hasDefinitionResolver(agent)) throw new Error('A file agent resolves its run options.');
    const options = await agent[OPERATIVE_RESOLVE_RUN_OPTIONS](LONG_INPUT, {
      runId: 'run-resolved',
    });
    await createActiveRun(options).result;

    expect(distinct(asked)).toEqual(['run-resolved']);
  });

  it('that the run may not have leaves the chat to go on uncompacted', async () => {
    const bureau = await compactingBureau(refusal('permission'));

    const run = await bureau.tasks.start('compactor', LONG_INPUT);
    const result = await run.result();

    expect(result.finishReason).toBe('stop-condition');
    expect(result.content).toBe('done');
  });

  it('that fails for any other reason still fails the step', async () => {
    const bureau = await compactingBureau(refusal('selection'));

    const run = await bureau.tasks.start('compactor', LONG_INPUT);
    const result = await run.result();

    expect(result.finishReason).toBe('error');
  });
});

const JUDGE_MODEL = 'anthropic/claude-haiku-5-5';
const JUDGE_FILE = JSON.stringify({
  kind: 'judge',
  description: 'Reads like release notes.',
  model: JUDGE_MODEL,
  rubric: 'The answer is written as release notes.',
});

describe('a goal’s judge', () => {
  it('asks its model for the attempt it judges', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bureau-model-call-'));
    directories.push(directory);
    await writeFile(join(directory, 'release-notes.json'), JUDGE_FILE);
    const parsed = parseValidatorFile('release-notes', JUDGE_FILE);
    if (!parsed.ok) throw new Error('fixture');
    const asked: (string | undefined)[] = [];
    const bureau = await createBureau<AgentDefinitions>({
      storage: new MemoryStorage(),
      durable: true,
      agents: { worker: workerAgent(answering('Release 1.2.')) },
      models: {
        catalog: createVendorCatalog().descriptors,
        generate: () => async (context) => {
          asked.push(context.runId);
          return { content: JSON.stringify({ passes: true, missing: [] }), toolCalls: [] };
        },
      },
      validatorSource: validatorFileDirectory(directory),
    });
    bureaus.push(bureau);

    await bureau.goals.create(
      goalRequest({ validator: { name: 'release-notes', version: parsed.version } }),
    );
    let attempt: string | undefined;
    await pollUntil(async () => {
      const goal = await bureau.goals.get('g1');
      attempt = goal?.attempts[0]?.runId;
      return goal !== undefined && (TERMINAL_STATUSES as readonly string[]).includes(goal.status);
    });

    expect(attempt).toBeDefined();
    expect(asked).toEqual([attempt]);
  });
});

describe('a decision a run asks for', () => {
  it('a scorer’s model is asked for the run it scores', async () => {
    const asked: (string | undefined)[] = [];
    let bureau: Bureau | undefined;
    bureau = await createBureau<AgentDefinitions>({
      storage: new MemoryStorage(),
      durable: true,
      agents: { worker: workerAgent(answering('Release 1.2.')) },
      models: {
        catalog: createVendorCatalog().descriptors,
        generate: () => async (context) => {
          asked.push(context.runId);
          return { content: JSON.stringify({ answer: true }), toolCalls: [] };
        },
      },
      scorers: {
        sampleRate: 1,
        list: [
          {
            name: 'asks',
            version: '1',
            score: async () => {
              await bureau!.decisions.decide({ kind: 'boolean', question: 'Good?' });
              return { outcome: 'pass' as const, message: 'Fine.' };
            },
          },
        ],
      },
    });
    bureaus.push(bureau);

    const run = await bureau.tasks.start('worker', 'go');
    await run.result();
    await waitUntil(() => asked.length > 0);

    expect(asked).toEqual([run.id]);
  });

  it('the decide tool’s model is asked for the run that called it', async () => {
    const asked: (string | undefined)[] = [];
    let steps = 0;
    const bureau = await createBureau<AgentDefinitions>({
      storage: new MemoryStorage(),
      durable: true,
      agents: {
        worker: workerAgent(async () => {
          steps += 1;
          return steps > 1
            ? done
            : {
                content: '',
                toolCalls: [
                  { id: 'call-1', name: 'decide', arguments: { kind: 'boolean', question: 'Go?' } },
                ],
              };
        }),
      },
      models: {
        catalog: createVendorCatalog().descriptors,
        generate: () => async (context) => {
          asked.push(context.runId);
          return { content: JSON.stringify({ answer: true }), toolCalls: [] };
        },
      },
    });
    bureaus.push(bureau);

    const run = await bureau.tasks.start('worker', 'go');
    await run.result();

    expect(asked).toEqual([run.id]);
  });
});
