import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { registeredCaptures } from '../../../scripts/chef/capture-inventory.ts';
import { parseArguments } from './design-review-capture.ts';
import {
  captureGrep,
  caseError,
  countListedTests,
  judgeCaseSelection,
  judgeComparisonCase,
  listingEnvironment,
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

  test('counts a case only when a test carries exactly that title, not a longer title that ends in it', () => {
    const longer = {
      title: 'payload size cleared: the field is emptied, which the form reads as null',
    };
    const exact = { title: 'which the form reads as null' };
    const suffix = 'which the form reads as null';
    expect(countListedTests({ suites: [{ suites: [{ specs: [longer] }] }] }, suffix)).toBe(0);
    expect(countListedTests({ suites: [{ suites: [{ specs: [exact] }] }] }, suffix)).toBe(1);
    // An exact title and a longer one that ends in it are both selected, so the case is ambiguous.
    expect(countListedTests({ suites: [{ specs: [exact, longer] }] }, suffix)).toBe(2);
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
});

describe('the planner reads the registry the hosted workflow reads (COR-2980)', () => {
  const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..');
  const repositoryPaths = new Set(
    specificationsFor('both')
      .map((path) => `applications/interborough/${path}`)
      .filter((path) => existsSync(resolve(repositoryRoot, path))),
  );
  const producer = readFileSync(
    resolve(repositoryRoot, 'applications/interborough/scripts/design-review-capture.ts'),
    'utf8',
  );
  const registered = registeredCaptures(producer, repositoryPaths);

  test.each(['showcase', 'stress'] as const)(
    'every %s specification the workflow can name is planned, and the workflow accepts each',
    (data) => {
      const listed = specificationsFor(data);
      const selectable = listed.filter(
        (path) =>
          repositoryPaths.has(`applications/interborough/${path}`) &&
          listed.filter((other) => other.split('/').at(-1) === path.split('/').at(-1)).length === 1,
      );
      expect(selectable.length).toBeGreaterThan(0);
      for (const path of selectable) {
        const selection = planNamedCapture({
          specifications: listed,
          specification: path.split('/').at(-1) ?? '',
          caseTitle: '',
          schemes: ['light'],
          data,
        });
        expect(typeof selection).toBe('object');
        expect(registered.has(`applications/interborough/${path}`)).toBe(true);
      }
    },
  );

  test('a test that only calls the capture helper is outside both', () => {
    expect(registered.has('applications/interborough/tests/e2e/24-define-agents.spec.ts')).toBe(
      false,
    );
    expect(
      planNamedCapture({
        specifications: specificationsFor('both'),
        specification: '24-define-agents.spec.ts',
        caseTitle: '',
        schemes: ['light'],
        data: 'both',
      }),
    ).toContain('is not registered');
  });
});
