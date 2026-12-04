#!/usr/bin/env bun
// Chef nightly: the heavy suites (`tests-slow`, the isolated lanes, and `browser`, the Playwright
// suites) run only in the nightly `main.yml` run on the default branch (owner decision, 2026-11-29:
// pre-1.0 software runs its heavy and flaky suites nightly, not on every pull request). A nightly
// run is a scheduled run, or a manual dispatch on the default branch, which `main.yml` names
// `Nightly`. Its newest conclusive run (a `cancelled` or `skipped` run says nothing) is the nightly
// verdict that `status` reports. `gate` is stricter: the newest nightly in any state must have
// succeeded, so a queued, running or cancelled one refuses the release.
//
//   bun scripts/chef/nightly.ts status [--repository <owner/name>] [--branch <name>]
//   bun scripts/chef/nightly.ts gate [--repository <owner/name>] [--branch <name>]
//   bun scripts/chef/nightly.ts report --run <id> [--repository <owner/name>]
//
// `status` prints the newest nightly and, when it is red, its failed jobs: the coordinator reads it
// at the start of a run and files or updates a COR Backlog issue for each failure the same day.
// `gate` exits 0 only when the newest nightly succeeded, and 1 when it is red or cannot be read:
// the release workflows run it before they publish, so nothing releases on a red nightly. `report`
// writes the Markdown summary of one run's failed jobs, which the nightly run itself appends to its
// job summary. Exit 2 is a usage error.

import { rootScriptEnvironment } from '../environment-configuration.ts';
import { MAIN_WORKFLOW } from './main-ci.ts';
import { defaultRunner, type Runner } from './process-runner.ts';

export const NIGHTLY_TITLE = 'Nightly';

/** Conclusions that are no verdict on the nightly. */
const inconclusive = new Set(['cancelled', 'skipped']);
/** Job conclusions that are a nightly failure. */
const failedConclusions = new Set(['failure', 'timed_out', 'startup_failure']);

export interface NightlyRun {
  id: string;
  conclusion: string;
  head: string;
  url: string;
  time: string;
}

export interface NightlyVerdict {
  run?: NightlyRun;
  /** Why the verdict is unknown, when GitHub could not say. */
  problem?: string;
}

export interface FailedJob {
  name: string;
  url: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/** The nightly-capable events: a push run is never a nightly run. */
export const NIGHTLY_EVENTS = ['schedule', 'workflow_dispatch'] as const;

/** A run GitHub has not titled yet carries the workflow's name; it may turn out to be a nightly. */
const UNTITLED = 'Main';

/**
 * The newest conclusive nightly `main.yml` run on `<branch>`. GitHub's filtered listings can omit a
 * recent run for hours (seen 2026-12-02), which would let an older green run hide a newer red one,
 * so the unfiltered listing is read too. Each event is also listed on its own, so many other runs
 * never push the nightly out of reach.
 *
 * `includeUnsettled` is the release gate's reading, and it fails closed: a newer nightly that is
 * queued, running (a rerun included) or cancelled is the newest, so an older green run never
 * answers for it.
 */
export function latestNightly(
  runner: Runner,
  repository: string,
  branch: string,
  { includeUnsettled = false }: { includeUnsettled?: boolean } = {},
): NightlyVerdict {
  const candidates: Record<string, unknown>[] = [];
  const settled = includeUnsettled ? [] : ['--status', 'completed'];
  const filters = [
    [],
    ...NIGHTLY_EVENTS.map((event) => ['--branch', branch, '--event', event, ...settled]),
  ];
  for (const filter of filters) {
    const listed = runner([
      'gh',
      'run',
      'list',
      '--repo',
      repository,
      '--workflow',
      MAIN_WORKFLOW,
      ...filter,
      '--limit',
      filter.length === 0 ? '100' : '20',
      '--json',
      'databaseId,conclusion,headSha,url,createdAt,event,displayTitle,headBranch,status',
    ]);
    if (listed.code !== 0)
      return {
        problem: `gh run list failed (exit ${listed.code}): ${listed.stderr.trim().split('\n')[0] ?? ''}`,
      };
    const parsed = parseJson(listed.stdout);
    if (!Array.isArray(parsed)) return { problem: 'gh run list printed no run list' };
    candidates.push(
      ...parsed.filter(
        (candidate): candidate is Record<string, unknown> =>
          candidate !== null &&
          typeof candidate === 'object' &&
          (filter.length > 0 ||
            (candidate['headBranch'] === branch &&
              (includeUnsettled || candidate['status'] === 'completed') &&
              NIGHTLY_EVENTS.some((event) => event === candidate['event']))),
      ),
    );
  }
  const record = candidates
    .filter((candidate) => {
      const nightly =
        text(candidate['event']) === 'schedule' ||
        text(candidate['displayTitle']) === NIGHTLY_TITLE;
      const conclusion = text(candidate['conclusion']);
      if (!includeUnsettled) return nightly && conclusion !== '' && !inconclusive.has(conclusion);
      return nightly || (conclusion === '' && text(candidate['displayTitle']) === UNTITLED);
    })
    // A stable sort: for one run, the unfiltered listing's row, read first, stays first.
    .toSorted((left, right) => text(right['createdAt']).localeCompare(text(left['createdAt'])))[0];
  if (record === undefined)
    return { problem: `no conclusive nightly ${MAIN_WORKFLOW} run on ${branch}` };
  return {
    run: {
      id: typeof record['databaseId'] === 'number' ? String(record['databaseId']) : '',
      conclusion: text(record['conclusion']),
      head: text(record['headSha']),
      url: text(record['url']),
      time: text(record['createdAt']),
    },
  };
}

/** The failed jobs of run `<id>`, or why they could not be read. */
export function failedJobs(runner: Runner, repository: string, id: string): FailedJob[] | string {
  const viewed = runner(['gh', 'run', 'view', id, '--repo', repository, '--json', 'jobs']);
  if (viewed.code !== 0)
    return `gh run view ${id} failed (exit ${viewed.code}): ${viewed.stderr.trim().split('\n')[0] ?? ''}`;
  const parsed = parseJson(viewed.stdout) as { jobs?: unknown } | undefined;
  if (parsed === undefined || !Array.isArray(parsed.jobs))
    return `gh run view ${id} printed no job list`;
  return parsed.jobs
    .filter(
      (job): job is Record<string, unknown> =>
        job !== null &&
        typeof job === 'object' &&
        failedConclusions.has(text((job as Record<string, unknown>)['conclusion'])),
    )
    .map((job) => ({ name: text(job['name']), url: text(job['url']) }));
}

/** One line naming the nightly verdict. */
export function renderVerdict(verdict: NightlyVerdict, branch: string): string {
  if (verdict.run === undefined) return `nightly unknown: ${verdict.problem ?? 'no run'}.`;
  const { run } = verdict;
  // Only the gate's reading can name a run with no conclusion: it is queued or running.
  const state =
    run.conclusion === '' ? 'not finished' : run.conclusion === 'success' ? 'green' : 'RED';
  return `${branch} nightly at ${run.head.slice(0, 12)}: ${run.conclusion || 'pending'} at ${run.time} (${state}) ${run.url}`.trim();
}

/** The Markdown summary of a nightly run's failed jobs. */
export function renderReport(runUrl: string, jobs: FailedJob[] | string): string {
  if (typeof jobs === 'string')
    return `## Nightly failures\n\nThe failed jobs of ${runUrl} could not be read: ${jobs}.\n`;
  if (jobs.length === 0) return `## Nightly\n\nEvery job of ${runUrl} passed.\n`;
  const lines = [
    '## Nightly failures',
    '',
    `${jobs.length} job(s) failed in ${runUrl}:`,
    '',
    ...jobs.map((job) => `- [${job.name}](${job.url})`),
    '',
    'File or update a COR Backlog issue for each failure today, with the failing case and this run as evidence. A test that fails here and passes on a rerun is a flake: it gets a root-cause issue, never a retry. Nothing releases while the nightly is red.',
    '',
  ];
  return lines.join('\n');
}

function option(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function repositoryName(runner: Runner, argv: readonly string[]): string {
  const given = option(argv, '--repository') ?? rootScriptEnvironment()['GITHUB_REPOSITORY'];
  if (given !== undefined && given !== '') return given;
  const viewed = runner([
    'gh',
    'repo',
    'view',
    '--json',
    'nameWithOwner',
    '--jq',
    '.nameWithOwner',
  ]);
  return viewed.code === 0 ? viewed.stdout.trim() : '';
}

/** The command line; returns the exit code. */
export function main(argv: readonly string[], runner: Runner = defaultRunner): number {
  const [command] = argv;
  const repository = repositoryName(runner, argv);
  const branch = option(argv, '--branch') ?? 'main';
  if (repository === '') {
    process.stderr.write('nightly: no repository (pass --repository <owner/name>).\n');
    return 2;
  }
  if (command === 'report') {
    const id = option(argv, '--run');
    if (id === undefined || !/^\d+$/.test(id)) {
      process.stderr.write('nightly: report needs --run <id>.\n');
      return 2;
    }
    const url = `https://github.com/${repository}/actions/runs/${id}`;
    process.stdout.write(renderReport(url, failedJobs(runner, repository, id)));
    return 0;
  }
  if (command !== 'status' && command !== 'gate') {
    process.stderr.write('usage: bun scripts/chef/nightly.ts status|gate|report [options]\n');
    return 2;
  }
  const verdict = latestNightly(runner, repository, branch, {
    includeUnsettled: command === 'gate',
  });
  process.stdout.write(`${renderVerdict(verdict, branch)}\n`);
  const green = verdict.run?.conclusion === 'success';
  if (command === 'gate') {
    if (!green)
      process.stderr.write(
        'nightly: refusing to release: the newest nightly run is not green. Fix it forward, or dispatch a nightly run on main and wait for it.\n',
      );
    return green ? 0 : 1;
  }
  if (verdict.run !== undefined && !green)
    process.stdout.write(
      renderReport(verdict.run.url, failedJobs(runner, repository, verdict.run.id)),
    );
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
