import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runRounds } from '../../../scripts/chef/design-rounds.ts';
import { mergeShards } from './design-review-merge.ts';
import { parseExpectation, runReceipts } from './design-review-source-receipts.ts';

const sha = 'a'.repeat(40);
const specification = 'grouped-approvals.spec.ts';
const caseTitle = 'shows a grouped approval';
const widths = [320, 375, 1280, 1920];
const schemes = ['light', 'dark'] as const;
const selection = { specification, case: caseTitle, data: 'showcase', scheme: 'both' };
const declared = {
  version: 1,
  specification,
  case: caseTitle,
  data: 'showcase',
  schemes: [...schemes],
  widths,
  states: [{ route: '/approvals', state: 'grouped' }],
};

interface Run {
  /** The scheme and width whose image is not written. */
  missingImage?: string;
  /** Lines appended to the light shard's manifest. */
  extraLines?: Record<string, unknown>[];
  failedTest?: boolean;
  receipt?: Record<string, unknown>;
  expectation?: unknown;
}

/** One hosted named capture: both shards, merged, then covered as the workflow does. */
async function hostedCapture(
  options: Run,
  body: (result: { out: string; code: number; coverage: unknown }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'design-review-expectation-'));
  const shardsDirectory = join(root, 'shards');
  const out = join(root, 'merged');
  try {
    for (const scheme of schemes) {
      const shard = join(shardsDirectory, `design-review-capture-1-${scheme}-3`);
      const lines = widths.map((width) => ({
        source: specification,
        route: '/approvals',
        state: 'grouped',
        width,
        colorScheme: scheme,
        viewport: `screens/${scheme}-${width}.png`,
      }));
      for (const line of lines)
        if (options.missingImage !== `${scheme}-${line.width}`)
          await Bun.write(join(shard, line.viewport), 'image');
      await Bun.write(
        join(shard, 'manifest.jsonl'),
        [...lines, ...(scheme === 'light' ? (options.extraLines ?? []) : [])]
          .map((line) => JSON.stringify(line))
          .join('\n'),
      );
      await Bun.write(
        join(shard, 'summary.json'),
        JSON.stringify({ captures: lines.length, clean: options.failedTest !== true }),
      );
      await Bun.write(
        join(shard, 'capture-source.json'),
        JSON.stringify({
          sha,
          sourceMode: 'archive',
          specification: `applications/interborough/tests/e2e/${specification}`,
          scheme,
          data: 'showcase',
          case: caseTitle,
          ...options.receipt,
        }),
      );
    }
    await mergeShards({
      shardsDirectory,
      out,
      schemes,
      shardCount: 6,
      shardIndexes: [3],
      selection: { specification, case: caseTitle },
    });
    const code = await runReceipts(
      [
        'cover',
        ...['--specification', specification, '--case', caseTitle],
        ...['--data', 'showcase', '--scheme', 'both'],
        ...['--out', out, '--shards', shardsDirectory, '--sha', sha],
      ],
      { CAPTURE_EXPECTATION: JSON.stringify(options.expectation ?? declared) },
    );
    const summary = (await Bun.file(join(out, 'summary.json')).json()) as { coverage?: unknown };
    await body({ out, code, coverage: summary.coverage });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The design round a coordinator dispatches on that capture, at `head`. */
const round = async (out: string, head = sha) => {
  const state = await mkdtemp(join(tmpdir(), 'design-review-rounds-'));
  try {
    return await runRounds(
      ['dispatch', '--branch', 'candidate', '--head', head, '--capture', out],
      { stateDirectory: state, withLock: async (_directory, operation) => operation() },
    );
  } finally {
    await rm(state, { recursive: true, force: true });
  }
};

describe('a named hosted capture with a declared expectation (COR-2986)', () => {
  test('complete desktop and phone coverage is usable for the capture review round', async () => {
    await hostedCapture({}, async ({ out, code, coverage }) => {
      expect(code).toBe(0);
      expect(coverage).toMatchObject({
        candidate: sha,
        case: caseTitle,
        expected: 8,
        missing: [],
        complete: true,
      });
      expect((await round(out)).code).toBe(0);
    });
  });

  test('a moved head refuses the round', async () => {
    await hostedCapture({}, async ({ out }) => {
      const result = await round(out, 'b'.repeat(40));
      expect(result.code).toBe(1);
      expect(result.output).toContain(`captured ${sha}`);
    });
  });

  const duplicate = {
    source: specification,
    route: '/approvals',
    state: 'grouped',
    width: 375,
    colorScheme: 'light',
    viewport: 'screens/light-320.png',
  };
  test.each<[string, Run]>([
    ['a missing image', { missingImage: 'dark-320' }],
    ['a duplicate identity', { extraLines: [duplicate] }],
    [
      'a capture from another specification',
      { extraLines: [{ ...duplicate, source: 'other.spec.ts', state: 'other' }] },
    ],
    ['a failed test', { failedTest: true }],
    ['a receipt for another revision', { receipt: { sha: 'b'.repeat(40) } }],
    ['a receipt for another case', { receipt: { case: 'another case' } }],
    [
      'a receipt for another specification',
      { receipt: { specification: 'applications/interborough/tests/e2e/other.spec.ts' } },
    ],
    [
      'a declared state nothing captured',
      { expectation: { ...declared, states: [{ route: '/approvals', state: 'empty' }] } },
    ],
    ['a declared width nothing captured', { expectation: { ...declared, widths: [768] } }],
  ])('%s blocks the round', async (_name, options) => {
    await hostedCapture(options, async ({ out, code, coverage }) => {
      expect(code).toBe(1);
      expect(coverage).toMatchObject({ complete: false });
      expect((await round(out)).code).toBe(1);
    });
  });

  test.each<[string, unknown]>([
    ['is not an object', 'text'],
    ['has no states', { ...declared, states: [] }],
    ['has no widths', { ...declared, widths: [] }],
    ['repeats a width', { ...declared, widths: [375, 375] }],
    ['omits a requested scheme', { ...declared, schemes: ['light'] }],
    ['names another case', { ...declared, case: 'another' }],
    ['names another specification', { ...declared, specification: 'other.spec.ts' }],
    ['names another fixture', { ...declared, data: 'stress' }],
    ['has an unknown field', { ...declared, expected: [] }],
    ['has a state with no route', { ...declared, states: [{ state: 'grouped' }] }],
  ])('a plan that %s is refused before anything is covered', (_name, value) => {
    expect(typeof parseExpectation(JSON.stringify(value), selection)).toBe('string');
    expect(typeof parseExpectation(JSON.stringify(declared), selection)).toBe('object');
  });
});

describe('the capture workflow binds the expectation (COR-2986)', () => {
  type Step = { if?: string; env?: Record<string, string>; run?: string };
  const workflow = async () =>
    Bun.YAML.parse(
      await Bun.file(
        new URL('../../../.github/workflows/design-review-capture.yml', import.meta.url),
      ).text(),
    ) as {
      on: { workflow_dispatch: { inputs: Record<string, unknown> } };
      jobs: Record<string, { steps: Step[] }>;
    };

  test('it is checked before any capture and covered after the merge', async () => {
    const { on, jobs } = await workflow();
    expect(Object.keys(on.workflow_dispatch.inputs)).toContain('expectation');
    const check = jobs['plan']?.steps.find((step) =>
      step.run?.includes('design-review-source-receipts.ts" check'),
    );
    const cover = jobs['merge']?.steps.find((step) =>
      step.run?.includes('design-review-source-receipts.ts" cover'),
    );
    for (const step of [check, cover]) {
      expect(step?.env?.['CAPTURE_EXPECTATION']).toBe('${{ inputs.expectation }}');
      expect(step?.run).toContain('$GITHUB_WORKSPACE/tooling/');
    }
    const render = jobs['capture']?.steps.find((step) => step.env?.['ARCHIVED_SOURCE']);
    // A declared expectation always renders from an archive of the exact revision.
    expect(render?.env?.['ARCHIVED_SOURCE']).toContain("inputs.expectation != ''");
    expect(render?.env?.['CAPTURE_REF']).toContain('github.sha');
  });
});
