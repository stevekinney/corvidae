import { describe, expect, test } from 'bun:test';

import { failedJobs, latestNightly, main, renderReport, renderVerdict } from './nightly.ts';
import type { Runner } from './process-runner.ts';

interface Listed {
  conclusion: string;
  event?: string;
  displayTitle?: string;
}

const list = (...runs: Listed[]) =>
  JSON.stringify(
    runs.map((run, index) => ({
      databaseId: index + 1,
      headSha: String(index).repeat(40),
      url: `https://x.test/${index + 1}`,
      createdAt: `2026-11-${String(28 - index).padStart(2, '0')}T09:00:00Z`,
      event: 'push',
      displayTitle: 'Main',
      ...run,
    })),
  );

const answering =
  (runs: string, jobs = JSON.stringify({ jobs: [] })): Runner =>
  (argv) => {
    if (argv[1] !== 'run' || argv[2] !== 'list') return { code: 0, stdout: jobs, stderr: '' };
    const event = argv[argv.indexOf('--event') + 1];
    const listed = (JSON.parse(runs) as { event: string }[]).filter((run) => run.event === event);
    return { code: 0, stdout: JSON.stringify(listed), stderr: '' };
  };

describe('latestNightly', () => {
  test('a green push run never stands in for the nightly', () => {
    const verdict = latestNightly(
      answering(
        list(
          { conclusion: 'success' },
          { conclusion: 'failure', event: 'schedule', displayTitle: 'Nightly' },
        ),
      ),
      'o/n',
      'main',
    );
    expect(verdict.run?.id).toBe('2');
    expect(verdict.run?.conclusion).toBe('failure');
  });

  test('a manual dispatch named Nightly counts, and a cancelled nightly says nothing', () => {
    const verdict = latestNightly(
      answering(
        list(
          { conclusion: 'cancelled', event: 'schedule', displayTitle: 'Nightly' },
          { conclusion: 'success', event: 'workflow_dispatch', displayTitle: 'Nightly' },
          { conclusion: 'failure', event: 'schedule', displayTitle: 'Nightly' },
        ),
      ),
      'o/n',
      'main',
    );
    expect(verdict.run?.id).toBe('2');
  });

  test('a newer red run the filtered listings omit still decides the verdict', () => {
    const stale = answering(
      list({ conclusion: 'success', event: 'schedule', displayTitle: 'Nightly' }),
    );
    const runner: Runner = (argv) =>
      argv.includes('--event')
        ? stale(argv)
        : {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              {
                databaseId: 9,
                conclusion: 'failure',
                createdAt: '2026-11-29T09:00:00Z',
                event: 'workflow_dispatch',
                displayTitle: 'Nightly',
                headBranch: 'main',
                status: 'completed',
              },
            ]),
          };
    expect(latestNightly(runner, 'o/n', 'main').run?.id).toBe('9');
  });

  test('lists each nightly event on its own and takes the newest across them', () => {
    const events: string[] = [];
    const runner: Runner = (argv) => {
      if (argv.includes('--event')) events.push(argv[argv.indexOf('--event') + 1] ?? '');
      return answering(
        list(
          { conclusion: 'success', event: 'workflow_dispatch', displayTitle: 'Nightly' },
          { conclusion: 'failure', event: 'schedule', displayTitle: 'Nightly' },
        ),
      )(argv);
    };
    expect(latestNightly(runner, 'o/n', 'main').run?.id).toBe('1');
    expect(events).toEqual(['schedule', 'workflow_dispatch']);
  });

  test('a dispatch on main that is not named Nightly (a P07 verification) is not a nightly', () => {
    expect(
      latestNightly(
        answering(
          list({ conclusion: 'success', event: 'workflow_dispatch', displayTitle: 'P07 x' }),
        ),
        'o/n',
        'main',
      ).problem,
    ).toBe('no conclusive nightly main.yml run on main');
  });

  test('a scheduled run from before the Nightly name still counts', () => {
    expect(
      latestNightly(answering(list({ conclusion: 'success', event: 'schedule' })), 'o/n', 'main')
        .run?.conclusion,
    ).toBe('success');
  });

  test('no nightly and an unreadable list are unknown', () => {
    expect(latestNightly(answering(list({ conclusion: 'success' })), 'o/n', 'main').problem).toBe(
      'no conclusive nightly main.yml run on main',
    );
    const failing: Runner = () => ({ code: 4, stdout: '', stderr: 'auth\nmore' });
    expect(latestNightly(failing, 'o/n', 'main').problem).toBe('gh run list failed (exit 4): auth');
  });
});

describe('failedJobs and the report', () => {
  const jobs = JSON.stringify({
    jobs: [
      { name: 'Browser suites / Chromium fixtures (1/4)', conclusion: 'failure', url: 'u1' },
      { name: 'Slow and integration tests', conclusion: 'timed_out', url: 'u2' },
      { name: 'Tests (cinder)', conclusion: 'success', url: 'u3' },
      { name: 'Test durations', conclusion: 'skipped', url: 'u4' },
    ],
  });

  test('names only the failed and timed-out jobs', () => {
    expect(failedJobs(answering('[]', jobs), 'o/n', '9')).toEqual([
      { name: 'Browser suites / Chromium fixtures (1/4)', url: 'u1' },
      { name: 'Slow and integration tests', url: 'u2' },
    ]);
  });

  test('the report links each failure and says to file a COR Backlog issue', () => {
    const report = renderReport('run-url', failedJobs(answering('[]', jobs), 'o/n', '9'));
    expect(report).toContain('- [Slow and integration tests](u2)');
    expect(report).toContain('COR Backlog issue');
    expect(renderReport('run-url', [])).toContain('Every job of run-url passed');
    expect(renderReport('run-url', 'unreadable')).toContain('could not be read: unreadable');
  });

  test('the verdict line marks a red nightly', () => {
    expect(
      renderVerdict(
        { run: { id: '1', conclusion: 'failure', head: 'a'.repeat(40), url: 'u', time: 't' } },
        'main',
      ),
    ).toContain('(RED)');
    expect(renderVerdict({ problem: 'none' }, 'main')).toBe('nightly unknown: none.');
  });
});

describe('the gate', () => {
  const nightly = (conclusion: string) =>
    answering(list({ conclusion, event: 'schedule', displayTitle: 'Nightly' }));

  test('passes only on a green nightly and refuses a red or unknown one', () => {
    expect(main(['gate', '--repository', 'o/n'], nightly('success'))).toBe(0);
    expect(main(['gate', '--repository', 'o/n'], nightly('failure'))).toBe(1);
    expect(main(['gate', '--repository', 'o/n'], answering('[]'))).toBe(1);
  });

  test.each([
    ['queued', { conclusion: '', displayTitle: 'Nightly' }],
    ['not titled yet', { conclusion: '', displayTitle: 'Main' }],
    ['cancelled', { conclusion: 'cancelled', displayTitle: 'Nightly' }],
  ])('refuses when a newer %s nightly stands above an older green one', (_state, newer) => {
    const runs = answering(
      list(
        { event: 'workflow_dispatch', ...newer },
        { conclusion: 'success', event: 'schedule', displayTitle: 'Nightly' },
      ),
    );
    expect(main(['gate', '--repository', 'o/n'], runs)).toBe(1);
  });

  test('a finished dispatch that is not a nightly never stands above the green nightly', () => {
    const runs = answering(
      list(
        { conclusion: 'failure', event: 'workflow_dispatch', displayTitle: 'Main' },
        { conclusion: 'success', event: 'schedule', displayTitle: 'Nightly' },
      ),
    );
    expect(main(['gate', '--repository', 'o/n'], runs)).toBe(0);
  });

  test('status reports without failing, and a bad command is a usage error', () => {
    expect(main(['status', '--repository', 'o/n'], nightly('failure'))).toBe(0);
    expect(main(['report', '--repository', 'o/n'], nightly('failure'))).toBe(2);
    expect(main(['other', '--repository', 'o/n'], nightly('failure'))).toBe(2);
  });
});
