import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { parseArguments } from './design-review-capture.ts';
import {
  captureGrep,
  caseError,
  countListedTests,
  judgeCaseSelection,
  judgeComparisonCase,
  listingEnvironment,
  listSelectedTests,
} from './design-review-case-check.ts';
import { planNamedCapture, resolveSpecification } from './design-review-selection.ts';
import { planShards, SHARD_COUNT } from './design-review-shards.ts';

const specificationsFor = (data: 'showcase' | 'stress' | 'both'): readonly string[] => {
  const options = parseArguments(['--out', '/tmp/selection', '--data', data]);
  if (typeof options === 'string') throw new Error(options);
  return options.specifications;
};

const everything = specificationsFor('both');

describe('captureGrep', () => {
  test('anchors the file first and the title last, with every metacharacter literal', () => {
    const title = 'a (b) [c] {d} e.f+g?h*i|j\\k "l" it\'s $x ^y - /z';
    const filter = new RegExp(captureGrep('some-file.spec.ts', title));
    expect(filter.test(`chromium e2e/some-file.spec.ts Describe › ${title}`.replace('›', ''))).toBe(
      true,
    );
    expect(filter.test(`chromium e2e/some-file.spec.ts ${title}`)).toBe(true);
    // A longer title that merely ends with the case, with no word break, is another test.
    expect(filter.test(`chromium e2e/some-file.spec.ts Describe x${title}`)).toBe(false);
    // And one that continues past it is too.
    expect(filter.test(`chromium e2e/some-file.spec.ts ${title} again`)).toBe(false);
    expect(filter.test(`chromium e2e/other-some-file.spec.ts ${title}`)).toBe(false);
  });

  test('selects the whole file without a case', () => {
    const filter = new RegExp(captureGrep('some-file.spec.ts'));
    expect(filter.test('chromium e2e/some-file.spec.ts anything at all')).toBe(true);
    expect(filter.test('chromium e2e/some-file-spec.ts anything')).toBe(false);
  });

  test('takes the same filter from a name and from the registered path', () => {
    expect(captureGrep('tests/e2e/a.spec.ts', 'one')).toBe(captureGrep('a.spec.ts', 'one'));
  });
});

describe('planNamedCapture', () => {
  const plan = (specification: string, caseTitle = '', data: 'showcase' | 'both' = 'both') =>
    planNamedCapture({
      specifications: specificationsFor(data),
      specification,
      caseTitle,
      schemes: ['light', 'dark'],
      data,
    });

  test('plans the one shard that holds the specification, and only that shard', () => {
    const selection = plan('schema-form-states.spec.ts', 'one case');
    if (typeof selection === 'string') throw new Error(selection);
    expect(selection.shards).toHaveLength(1);
    expect(selection.case).toBe('one case');
    const shard = planShards(everything, SHARD_COUNT).find(
      ({ index }) => index === selection.shards[0],
    );
    expect(shard?.specifications).toContain(selection.specification);
    // Exactly one shard of the full plan holds it, so one shard per scheme is the whole job.
    expect(
      planShards(everything, SHARD_COUNT).filter((candidate) =>
        candidate.specifications.includes(selection.specification),
      ),
    ).toHaveLength(1);
  });

  test('plans from the specifications the selected data holds', () => {
    const selection = planNamedCapture({
      specifications: specificationsFor('showcase'),
      specification: 'schema-form-states.spec.ts',
      caseTitle: '',
      schemes: ['dark'],
      data: 'showcase',
    });
    if (typeof selection === 'string') throw new Error(selection);
    expect(selection).toMatchObject({ case: null, schemes: ['dark'], data: 'showcase' });
    const shards = planShards(specificationsFor('showcase'), SHARD_COUNT);
    expect(shards[(selection.shards[0] ?? 0) - 1]?.specifications).toContain(
      selection.specification,
    );
  });

  test('rejects an unknown specification during planning', () => {
    expect(plan('no-such-file.spec.ts')).toBe(
      'Capture specification "no-such-file.spec.ts" is not registered for the selected data',
    );
    // A real end-to-end file outside the capture allowlist is not a capture specification either.
    expect(plan('24-define-agents.spec.ts')).toContain('is not registered');
  });

  test('rejects a name that is not one file name', () => {
    for (const name of ['../a.spec.ts', 'tests/e2e/a.spec.ts', 'a.ts', '', 'A.spec.ts']) {
      expect(typeof plan(name)).toBe('string');
    }
  });

  test('rejects a case that cannot be one literal line', () => {
    expect(plan('schema-form-states.spec.ts', 'two\nlines')).toContain('one line');
    expect(plan('schema-form-states.spec.ts', ' padded')).toContain('space');
    expect(caseError('x'.repeat(401))).toContain('at most');
  });
});

describe('resolveSpecification', () => {
  test('refuses a name that two registered paths share', () => {
    expect(
      resolveSpecification(['tests/e2e/a.spec.ts', 'tests/panels/a.spec.ts'], 'a.spec.ts'),
    ).toEqual({ error: 'Capture specification "a.spec.ts" is ambiguous' });
  });
});

describe('judgeCaseSelection', () => {
  const base = { specification: 'tests/e2e/a.spec.ts', caseTitle: 'one' };

  test('accepts exactly one test and names an absent or ambiguous title', () => {
    expect(judgeCaseSelection({ ...base, selected: 1 })).toBeUndefined();
    expect(judgeCaseSelection({ ...base, selected: 0, revision: 'the base' })).toBe(
      'Capture case "one" is absent from tests/e2e/a.spec.ts at the base',
    );
    expect(judgeCaseSelection({ ...base, selected: 2 })).toBe(
      'Capture case "one" is ambiguous in tests/e2e/a.spec.ts: it selects 2 tests',
    );
  });
});

describe('judgeComparisonCase', () => {
  const base = { specification: 'a.spec.ts', caseTitle: 'one' };

  test('passes only when both revisions select exactly one test', () => {
    expect(
      judgeComparisonCase({
        ...base,
        revisions: [
          { revision: 'the merge base', selected: 1 },
          { revision: 'the candidate', selected: 1 },
        ],
      }),
    ).toEqual([]);
  });

  test('names an absent title and an ambiguous title in either revision, and both when both fail', () => {
    expect(
      judgeComparisonCase({
        ...base,
        revisions: [
          { revision: 'the merge base', selected: 0 },
          { revision: 'the candidate', selected: 1 },
        ],
      }),
    ).toEqual(['Capture case "one" is absent from a.spec.ts at the merge base']);
    expect(
      judgeComparisonCase({
        ...base,
        revisions: [
          { revision: 'the merge base', selected: 1 },
          { revision: 'the candidate', selected: 3 },
        ],
      }),
    ).toEqual([
      'Capture case "one" is ambiguous in a.spec.ts at the candidate: it selects 3 tests',
    ]);
    expect(
      judgeComparisonCase({
        ...base,
        revisions: [
          { revision: 'the merge base', selected: 0 },
          { revision: 'the candidate', selected: 2 },
        ],
      }),
    ).toHaveLength(2);
  });
});

describe('countListedTests', () => {
  test('counts specs through nested suites and nothing from an empty listing', () => {
    expect(
      countListedTests({
        suites: [
          { specs: [{}], suites: [{ specs: [{}, {}] }] },
          { suites: [{ suites: [{ specs: [{}] }] }] },
        ],
      }),
    ).toBe(4);
    expect(countListedTests({ suites: [], errors: [{ message: 'Error: No tests found.' }] })).toBe(
      0,
    );
    expect(countListedTests(undefined)).toBe(0);
  });
});

describe('the standalone workflow plan', () => {
  const read = async () =>
    Bun.YAML.parse(
      await Bun.file(
        new URL('../../../.github/workflows/design-review-capture.yml', import.meta.url),
      ).text(),
    ) as {
      jobs: Record<
        string,
        { steps?: { id?: string; if?: string; run?: string; env?: Record<string, string> }[] }
      >;
    };
  const named = "${{ inputs.specification != '' && inputs.base_ref == '' }}";

  test('plans a named capture before any runner starts, and only that capture', async () => {
    const workflow = await read();
    const steps = workflow.jobs['plan']?.steps ?? [];
    const selection = steps.find((step) => step.id === 'selection');
    expect(selection?.run).toBe('bun scripts/design-review-selection.ts plan');
    expect(selection?.env).toEqual({
      CAPTURE_SCHEME: '${{ inputs.scheme }}',
      CAPTURE_DATA: '${{ inputs.data }}',
      CAPTURE_SPECIFICATION: '${{ inputs.specification }}',
      CAPTURE_CASE: '${{ inputs.case }}',
    });
    // The unfiltered and paired plans pay for no checkout or install.
    for (const step of steps.filter((candidate) => candidate.id !== 'schemes')) {
      expect(step.if).toBe(named);
    }
    const schemes = steps.find((step) => step.id === 'schemes');
    expect(schemes?.env?.['SELECTED_SHARDS']).toBe('${{ steps.selection.outputs.shards }}');
    expect(schemes?.run).toContain('echo "shards=$SELECTED_SHARDS" >> "$GITHUB_OUTPUT"');
    expect(schemes?.run).toContain('echo \'shards=[1,2,3,4,5,6]\' >> "$GITHUB_OUTPUT"');
    expect(schemes?.run).toContain('A case needs the specification that holds it');
  });

  test('the merge expects the planned shard and records the selection, for a named capture only', async () => {
    const workflow = await read();
    const merge = workflow.jobs['merge']?.steps?.find((step) =>
      step.run?.includes('design-review-merge.ts'),
    );
    expect(merge?.env?.['PLANNED_SHARDS']).toBe('${{ needs.plan.outputs.shards }}');
    expect(merge?.run).toContain('[[ -n "$CAPTURE_SPECIFICATION" && -z "$BASE_REF" ]]');
    expect(merge?.run).toContain(
      '--shard-indexes "$planned" --specification "$CAPTURE_SPECIFICATION"',
    );
    expect(merge?.run).toContain('--shards "$SHARD_COUNT" "${named[@]}"');
  });
});

describe('listing a case the way the capture names it', () => {
  test('sets the capture environment a listing needs and keeps one the caller set', () => {
    expect(listingEnvironment({ PATH: '/bin' })).toMatchObject({
      PATH: '/bin',
      INTERBOROUGH_DESIGN_REVIEW_CAPTURE: 'unwritten-listing',
      INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'light',
    });
    expect(
      listingEnvironment({
        INTERBOROUGH_DESIGN_REVIEW_CAPTURE: '/captures',
        INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'dark',
      }),
    ).toMatchObject({
      INTERBOROUGH_DESIGN_REVIEW_CAPTURE: '/captures',
      INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'dark',
    });
  });

  // 00-showcase.spec.ts adds 1920 to a route's widths only while a capture directory is set, so its
  // title in a capture differs from its title in an ordinary run (COR-2934's first hosted attempt
  // listed the ordinary title, passed planning, and found no test in the capture).
  test('selects the title a capture sees, and none that only an ordinary run names', async () => {
    const applicationDirectory = resolve(import.meta.dir, '..');
    const route = '/agents/new holds believable content at';
    expect(
      await listSelectedTests(
        applicationDirectory,
        '00-showcase.spec.ts',
        `${route} 1280, 1920, 768, 375 pixels`,
      ),
    ).toBe(1);
    expect(
      await listSelectedTests(
        applicationDirectory,
        '00-showcase.spec.ts',
        `${route} 1280, 768, 375 pixels`,
      ),
    ).toBe(0);
  });
});
