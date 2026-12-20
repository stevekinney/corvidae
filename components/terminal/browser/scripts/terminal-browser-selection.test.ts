import { describe, expect, test } from 'bun:test';

import {
  flattenReport,
  narrowingArguments,
  resultProblems,
  selectionProblems,
  TERMINAL_BEHAVIORAL_SPECS,
  TERMINAL_FILE_FILTER,
  TERMINAL_PROJECTS,
  TERMINAL_VISUAL_SPEC,
  terminalEnvironment,
  titlesByFile,
  type SelectedTest,
} from './terminal-browser-selection.ts';

const FIXTURES = 3;

function full(): SelectedTest[] {
  const tests: SelectedTest[] = [];
  for (const project of TERMINAL_PROJECTS) {
    for (const file of TERMINAL_BEHAVIORAL_SPECS) {
      for (const title of ['one', 'two']) {
        tests.push({ file, project, title, skipped: false, outcome: 'passed' });
      }
    }
  }
  for (let index = 0; index < 2 * 3 * FIXTURES + 2; index += 1) {
    tests.push({
      file: TERMINAL_VISUAL_SPEC,
      project: 'chromium',
      title: `cell ${index}`,
      skipped: false,
      outcome: 'passed',
    });
  }
  return tests;
}

describe('the required terminal selection', () => {
  test('the full matrix has no problems', () => {
    expect(selectionProblems(full(), FIXTURES)).toEqual([]);
  });

  test('a missing browser is named', () => {
    const tests = full().filter((candidate) => candidate.project !== 'webkit-terminal');
    const problems = selectionProblems(tests, FIXTURES);
    expect(problems).toContain('no test is selected for the webkit-terminal project');
    expect(problems.some((problem) => problem.includes('has no test in webkit-terminal'))).toBe(
      true,
    );
  });

  test('one spec missing from one browser is named', () => {
    const tests = full().filter(
      (candidate) =>
        !(
          candidate.file === 'terminal-input.playwright.ts' &&
          candidate.project === 'firefox-terminal'
        ),
    );
    expect(selectionProblems(tests, FIXTURES)).toContain(
      'terminal-input.playwright.ts has no test in firefox-terminal',
    );
  });

  test('uneven counts between browsers are a problem', () => {
    const tests = full();
    tests.splice(
      tests.findIndex(
        (candidate) =>
          candidate.file === 'terminal-vt.playwright.ts' && candidate.project === 'webkit-terminal',
      ),
      1,
    );
    expect(selectionProblems(tests, FIXTURES).join('\n')).toContain(
      'terminal-vt.playwright.ts selects different numbers of tests per browser: 2, 2, 1',
    );
  });

  test('a lost baseline cell, an extra browser for the baselines, and a skip are problems', () => {
    const lost = full();
    lost.pop();
    expect(selectionProblems(lost, FIXTURES).join('\n')).toContain('the matrix needs 20');
    const extra = [
      ...full(),
      {
        file: TERMINAL_VISUAL_SPEC,
        project: 'firefox-terminal',
        title: 'x',
        skipped: false,
        outcome: undefined,
      },
    ];
    expect(selectionProblems(extra, FIXTURES)).toContain(
      `${TERMINAL_VISUAL_SPEC} must not run in firefox-terminal`,
    );
    const skipped = full();
    skipped[0] = { ...skipped[0]!, skipped: true };
    expect(selectionProblems(skipped, FIXTURES).join('\n')).toContain('is skipped');
  });

  test('an unrelated spec is not part of the terminal selection', () => {
    const tests = [
      ...full(),
      {
        file: 'smoke.spec.ts',
        project: 'chromium',
        title: 'x',
        skipped: false,
        outcome: undefined,
      },
    ];
    expect(selectionProblems(tests, FIXTURES)).toContain(
      'smoke.spec.ts is selected but is not a terminal spec (chromium)',
    );
  });

  test('an empty selection fails', () => {
    expect(selectionProblems([], FIXTURES).length).toBeGreaterThan(0);
  });
});

describe('the terminal environment', () => {
  test('overrides the component scope with the terminal, which wins over a leftover scope', () => {
    expect(terminalEnvironment()).toEqual({ CINDER_TEST_COMPONENTS: 'terminal' });
    // Spread after the inherited environment, as the runner does, it replaces a leftover scope.
    const inherited: Record<string, string> = { KEEP: 'yes', CINDER_TEST_COMPONENTS: 'button' };
    const merged: Record<string, string> = { ...inherited, ...terminalEnvironment() };
    expect(merged).toEqual({ KEEP: 'yes', CINDER_TEST_COMPONENTS: 'terminal' });
  });
});

describe('the file filter', () => {
  const filter = new RegExp(TERMINAL_FILE_FILTER);

  test('selects terminal specs in a tests directory and nothing else', () => {
    expect(
      filter.test('/work/components/terminal/browser/tests/terminal-input.playwright.ts'),
    ).toBe(true);
    expect(filter.test('/home/terminal-work/components/dropdown/browser/tests/smoke.spec.ts')).toBe(
      false,
    );
    expect(filter.test('/work/tests/other-terminal-input.playwright.ts')).toBe(false);
    expect(filter.test('/work/tests/terminal-support.ts')).toBe(false);
    expect(filter.test('/work/src/terminal-input.playwright.ts')).toBe(false);
  });
});

describe('the recorded title manifest', () => {
  const recorded = () => titlesByFile(full());

  test('the full selection matches the manifest it recorded', () => {
    expect(selectionProblems(full(), FIXTURES, recorded())).toEqual([]);
  });

  test('a test deleted from every browser fails the guard, not only one removed from a browser', () => {
    const manifest = recorded();
    const without = full().filter(
      (candidate) => !(candidate.file === 'terminal-vt.playwright.ts' && candidate.title === 'two'),
    );
    const problems = selectionProblems(without, FIXTURES, manifest).join('\n');
    expect(problems).toContain('terminal-vt.playwright.ts › two is missing in chromium');
    expect(problems).toContain('terminal-vt.playwright.ts › two is missing in webkit-terminal');
  });

  test('a visual cell that was recorded and is gone fails the guard', () => {
    const manifest = recorded();
    const without = full().filter((candidate) => candidate.title !== 'cell 3');
    expect(selectionProblems(without, FIXTURES, manifest).join('\n')).toContain(
      `${TERMINAL_VISUAL_SPEC} › cell 3 is missing in chromium`,
    );
  });

  test('a test nobody recorded, and a spec with no entry, are named', () => {
    const manifest = recorded();
    const added = [
      ...full(),
      {
        file: 'terminal-vt.playwright.ts',
        project: 'chromium',
        title: 'new',
        skipped: false,
        outcome: undefined,
      },
    ];
    expect(selectionProblems(added, FIXTURES, manifest).join('\n')).toContain(
      'terminal-vt.playwright.ts › new (chromium) is not in the recorded manifest',
    );
    const { 'terminal-vt.playwright.ts': _removed, ...rest } = manifest;
    expect(selectionProblems(full(), FIXTURES, rest)).toContain(
      'terminal-vt.playwright.ts has no entry in the recorded manifest',
    );
  });
});

describe('the terminal run', () => {
  test('with narrowed arguments the subset that ran must be selected, passing and not empty', () => {
    const selected = full();
    const ran = selected.slice(0, 3);
    expect(resultProblems(selected, ran, { subset: true })).toEqual([]);
    expect(resultProblems(selected, [], { subset: true })).toEqual(['no test ran']);
    expect(
      resultProblems(selected, [{ ...ran[0]!, outcome: 'failed' }], { subset: true })[0],
    ).toContain('ended as failed');
    expect(
      resultProblems(selected, [{ ...ran[0]!, title: 'unknown' }], { subset: true })[0],
    ).toContain('ran but was not selected');
  });

  test('every selected test must report a pass', () => {
    const selected = full();
    expect(resultProblems(selected, selected)).toEqual([]);
    const broken = selected.map((candidate, index) =>
      index === 0 ? { ...candidate, outcome: 'timedOut' } : candidate,
    );
    expect(resultProblems(selected, broken)[0]).toContain('ended as timedOut');
    expect(resultProblems(selected, selected.slice(1))[0]).toContain('were selected but');
  });
});

describe('the arguments that narrow a terminal run', () => {
  test('a worker count alone does not narrow, so a plain run keeps its completeness check', () => {
    for (const argumentsList of [
      ['--workers=4'],
      ['--workers', '4'],
      ['-j', '4'],
      ['-j4'],
      ['--workers=2', '-j', '3'],
    ]) {
      expect(narrowingArguments(argumentsList)).toEqual([]);
    }
    // Narrowing is judged by the same rule the runner uses: nothing narrowed means the full check.
    const selected = full();
    expect(resultProblems(selected, selected.slice(1), { subset: false })[0]).toContain(
      'were selected but',
    );
  });

  test('a real filter still narrows, with or without a worker count beside it', () => {
    expect(narrowingArguments(['--grep=resize'])).toEqual(['--grep=resize']);
    expect(narrowingArguments(['--workers=4', '--grep', 'resize'])).toEqual(['--grep', 'resize']);
    expect(narrowingArguments(['-j', '4', 'terminal-a.playwright.ts'])).toEqual([
      'terminal-a.playwright.ts',
    ]);
  });
});

describe('flattenReport', () => {
  test('walks nested suites and reads the project, skip state and last result', () => {
    const tests = flattenReport({
      suites: [
        {
          file: 'tests/terminal-vt.playwright.ts',
          suites: [
            {
              specs: [
                {
                  title: 'a test',
                  file: 'tests/terminal-vt.playwright.ts',
                  tests: [
                    {
                      projectName: 'chromium',
                      expectedStatus: 'passed',
                      results: [{ status: 'failed' }, { status: 'passed' }],
                    },
                    { projectName: 'webkit-terminal', annotations: [{ type: 'skip' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(tests).toEqual([
      {
        file: 'terminal-vt.playwright.ts',
        project: 'chromium',
        title: 'a test',
        skipped: false,
        outcome: 'passed',
      },
      {
        file: 'terminal-vt.playwright.ts',
        project: 'webkit-terminal',
        title: 'a test',
        skipped: true,
        outcome: undefined,
      },
    ]);
  });
});
