/**
 * `bun scripts/browser-fixtures/scripts/refresh-baselines-ci.ts render|merge|apply` (COR-2856)
 *
 * A full visual-baseline refresh in CI's ephemeral arm64 runners instead of on the development
 * host. `.github/workflows/baseline-refresh.yml` runs it in three steps:
 *
 * - `render --shard=<n>/<total> --out <directory>`, once per shard on a native arm64 runner. It
 *   runs the local refresh's own Docker wrapper (`startRendererRun`), so the Dockerfile, the
 *   container command and the authenticity check are the local refresh's, and copies the run's
 *   output with a `shard.json` record.
 * - `merge --in <directory> --out <directory> --sha <sha>` combines the shards into one full-run
 *   output, refusing, and writing nothing, unless they are every shard of one full render of
 *   `<sha>` on one renderer.
 * - `apply <run id> [--accept-behavioural-failures] [--apply-below-threshold]`, on the owner's checkout at that commit,
 *   downloads the merged artifact and hands it to `applyUpdateRun`, the local refresh's own
 *   decide-report-apply step. A merged run is full and unfiltered, so unlike a locally sharded run
 *   it removes orphans and writes one `provenance.json`.
 *
 * See "Refreshing on CI" in `scripts/browser-fixtures/visual-baselines.md`.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { environmentConfiguration } from '../environment-configuration.ts';
import { parseRegeneratedList } from './baseline-diff-report.ts';
import {
  LINUX_BASELINE_DIRECTORY,
  PROVENANCE_FILE_NAME,
  parseBaselineProvenance,
  type BaselineComponentScope,
  type BaselineProvenance,
} from './baseline-provenance.ts';
import { checkRunHead } from './baselines-from-run.ts';
import { createRunDirectory, type HostLoadReading } from './docker-baseline-runner.ts';
import {
  RESULTS_FILE_NAME,
  summarizePlaywrightResults,
  type SuiteResults,
} from './suite-results.ts';
import {
  applyUpdateRun,
  startRendererRun,
  terminalOutput,
  workingTreeTarget,
  type UpdateRun,
} from './update-snapshots-docker.ts';

/** The shards `baseline-refresh.yml` renders. A local six-shard run took 4.5 minutes per shard. */
export const SHARD_COUNT = 6;

/** What `render` records beside a shard's output, for `merge` to check. */
export type ShardRecord = {
  shard: number;
  total: number;
  sha: string;
  exitCode: number;
  componentScope: BaselineComponentScope;
  hostLoad: { start: HostLoadReading; end: HostLoadReading };
};

/** What `merge` records beside the merged output, for `apply` to check. */
export type MergedRecord = {
  sha: string;
  exitCode: number;
  shards: number;
  hostLoad: { start: HostLoadReading; end: HostLoadReading };
};

const SHARD_RECORD = 'shard.json';
const MERGED_RECORD = 'run.json';
const MANIFEST = 'manifest.json';
const REGENERATED = 'regenerated.txt';

/** `--shard=<n>/<total>`, with `1 ≤ n ≤ total`; anything else throws. */
export function parseShardArgument(argument: string | undefined): { shard: number; total: number } {
  const match = /^--shard=(\d+)\/(\d+)$/.exec(argument ?? '');
  const shard = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || shard < 1 || total < 1 || shard > total) {
    throw new Error(
      `Expected --shard=<n>/<total> with 1 ≤ n ≤ total, got ${argument ?? 'nothing'}.`,
    );
  }
  return { shard, total };
}

/**
 * Why `render` may not run under the `CINDER_TEST_COMPONENTS` scope it was given, or undefined
 * when it may. The caller reads the scope through `environmentConfiguration()`.
 */
export function renderRefusal(componentScope: string | undefined): string | undefined {
  const scope = componentScope?.trim();
  if (scope) {
    return `CINDER_TEST_COMPONENTS is "${scope}", but a CI refresh renders the full set only. Refresh a component locally with \`bun run test:browser:update:docker\`.`;
  }
  return undefined;
}

/**
 * The shards' Playwright reports as one summary: each read by the local refresh's own parser, so
 * a truncated or malformed report throws, then counts summed and lists concatenated in order.
 */
export function mergeSuiteResults(reports: readonly string[]): SuiteResults {
  const merged: SuiteResults = {
    expected: 0,
    unexpected: 0,
    flaky: 0,
    skipped: 0,
    failures: [],
    flakyTests: [],
    skippedTests: [],
    globalErrors: [],
    selected: 0,
    executed: 0,
    notRun: [],
  };
  for (const report of reports) {
    const results = summarizePlaywrightResults(report);
    merged.expected += results.expected;
    merged.unexpected += results.unexpected;
    merged.flaky += results.flaky;
    merged.skipped += results.skipped;
    merged.selected += results.selected;
    merged.executed += results.executed;
    merged.failures.push(...results.failures);
    merged.flakyTests.push(...results.flakyTests);
    merged.skippedTests.push(...results.skippedTests);
    merged.globalErrors.push(...results.globalErrors);
    merged.notRun.push(...results.notRun);
  }
  return merged;
}

type Shard = { directory: string; record: ShardRecord };
export type MergeResult = { ok: true; exitCode: number } | { ok: false; reason: string };

function readShards(inDirectory: string): Shard[] {
  return readdirSync(inDirectory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(inDirectory, entry.name, SHARD_RECORD)),
    )
    .map((entry) => {
      const directory = join(inDirectory, entry.name);
      const record = JSON.parse(readFileSync(join(directory, SHARD_RECORD), 'utf8')) as ShardRecord;
      return { directory, record };
    })
    .toSorted((left, right) => left.record.shard - right.record.shard);
}

/** Why the shards are not one full render of `sha` on one renderer, or undefined when they are. */
function shardProblem(shards: readonly Shard[], sha: string): string | undefined {
  const first = shards[0];
  if (first === undefined) return 'No shard artifact was found.';
  const total = first.record.total;
  if (shards.some((shard) => shard.record.total !== total)) {
    return `The shards disagree on their total: ${shards.map((shard) => `shard ${shard.record.shard} of ${shard.record.total}`).join(', ')}.`;
  }
  for (let expected = 1; expected <= total; expected += 1) {
    const count = shards.filter((shard) => shard.record.shard === expected).length;
    if (count === 0)
      return `shard ${expected} of ${total} is missing; a crashed shard uploads nothing.`;
    if (count > 1) return `shard ${expected} of ${total} appears ${count} times.`;
  }
  if (shards.length !== total) return `Expected ${total} shards, found ${shards.length}.`;

  let reference: string | undefined;
  let manifest: string | undefined;
  const owner = new Map<string, number>();
  for (const { directory, record } of shards) {
    const name = `shard ${record.shard}`;
    if (record.sha !== sha) return `${name} rendered commit ${record.sha}, not ${sha}.`;
    if (record.componentScope !== 'all') {
      return `${name} ran with component scope ${JSON.stringify(record.componentScope)}; a CI refresh renders the full set.`;
    }
    if (record.exitCode !== 0 && record.exitCode !== 1) {
      return `${name} exited ${record.exitCode}; only a suite that completed (exit code 0 or 1) is merged.`;
    }
    if (!existsSync(join(directory, RESULTS_FILE_NAME))) {
      return `${name} left no ${RESULTS_FILE_NAME}, so its run never completed.`;
    }
    const provenancePath = join(directory, 'linux', PROVENANCE_FILE_NAME);
    if (!existsSync(provenancePath)) {
      return `${name} wrote no provenance, so its run never completed.`;
    }
    const provenance = parseBaselineProvenance(readFileSync(provenancePath, 'utf8'));
    if (provenance.renderedSourceSha !== sha) {
      return `${name}'s provenance names commit ${provenance.renderedSourceSha}, not ${sha}.`;
    }
    const comparable = JSON.stringify({ ...provenance, suiteExitCode: 0 });
    reference ??= comparable;
    if (comparable !== reference) {
      return `${name}'s provenance differs from shard 1's in more than its exit code: the shards ran on different renderers.`;
    }
    const manifestPath = join(directory, MANIFEST);
    const shardManifest = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '';
    manifest ??= shardManifest;
    if (shardManifest !== manifest) return `${name}'s ${MANIFEST} differs from shard 1's.`;
    const regenerated = parseRegeneratedList(
      readFileSync(join(directory, REGENERATED), 'utf8'),
      LINUX_BASELINE_DIRECTORY,
    );
    for (const path of regenerated) {
      const previous = owner.get(path);
      if (previous !== undefined)
        return `shards ${previous} and ${record.shard} both rendered ${path}.`;
      owner.set(path, record.shard);
    }
  }
  try {
    mergeSuiteResults(
      shards.map(({ directory }) => readFileSync(join(directory, RESULTS_FILE_NAME), 'utf8')),
    );
  } catch (error) {
    return `A shard's ${RESULTS_FILE_NAME} is not a complete Playwright report (${error instanceof Error ? error.message : String(error)}).`;
  }
  return undefined;
}

/**
 * Merges the shard artifacts under `inDirectory` into one full-run output at `outDirectory`, in
 * the shape `applyUpdateRun` reads. Writes nothing when the shards are not one full render.
 */
export async function mergeShards(options: {
  inDirectory: string;
  outDirectory: string;
  sha: string;
}): Promise<MergeResult> {
  const { inDirectory, outDirectory, sha } = options;
  if (existsSync(outDirectory)) return { ok: false, reason: `${outDirectory} already exists.` };
  const shards = readShards(inDirectory);
  const problem = shardProblem(shards, sha);
  if (problem !== undefined) return { ok: false, reason: problem };

  const exitCode = shards.every(({ record }) => record.exitCode === 0) ? 0 : 1;
  const out = join(outDirectory, 'out');
  const linux = join(out, 'linux');
  mkdirSync(linux, { recursive: true });
  const regenerated: string[] = [];
  for (const { directory, record } of shards) {
    cpSync(join(directory, 'linux'), linux, { recursive: true });
    regenerated.push(
      ...parseRegeneratedList(
        readFileSync(join(directory, REGENERATED), 'utf8'),
        LINUX_BASELINE_DIRECTORY,
      ),
    );
    mkdirSync(join(out, 'shards', String(record.shard)), { recursive: true });
    cpSync(
      join(directory, RESULTS_FILE_NAME),
      join(out, 'shards', String(record.shard), RESULTS_FILE_NAME),
    );
  }
  const first = shards[0] as Shard;
  const last = shards.at(-1) as Shard;
  const provenance: BaselineProvenance = {
    ...parseBaselineProvenance(
      readFileSync(join(first.directory, 'linux', PROVENANCE_FILE_NAME), 'utf8'),
    ),
    suiteExitCode: exitCode,
  };
  writeFileSync(join(linux, PROVENANCE_FILE_NAME), `${JSON.stringify(provenance, null, 2)}\n`);
  writeFileSync(
    join(out, REGENERATED),
    regenerated
      .toSorted()
      .map((path) => `${LINUX_BASELINE_DIRECTORY}/${path}\n`)
      .join(''),
  );
  cpSync(join(first.directory, MANIFEST), join(out, MANIFEST));
  const merged: MergedRecord = {
    sha,
    exitCode,
    shards: first.record.total,
    hostLoad: { start: first.record.hostLoad.start, end: last.record.hostLoad.end },
  };
  writeFileSync(join(outDirectory, MERGED_RECORD), `${JSON.stringify(merged, null, 2)}\n`);
  return { ok: true, exitCode };
}

export type AppliedRun = { ok: true; run: UpdateRun } | { ok: false; reason: string };

/**
 * The `UpdateRun` a merged artifact describes, for `applyUpdateRun`: full and unfiltered, over
 * the artifact's directory. Refuses an artifact rendered from any commit but `head`.
 */
export function appliedRunFromArtifact(
  artifactDirectory: string,
  options: { head: string; accept: boolean; applyBelowThreshold?: boolean },
): AppliedRun {
  const recordPath = join(artifactDirectory, MERGED_RECORD);
  if (!existsSync(recordPath)) return { ok: false, reason: `${recordPath} does not exist.` };
  const record = JSON.parse(readFileSync(recordPath, 'utf8')) as MergedRecord;
  const head = checkRunHead(record.sha, options.head);
  if (!head.ok) return { ok: false, reason: head.message };
  const reports: string[] = [];
  for (let shard = 1; shard <= record.shards; shard += 1) {
    const path = join(artifactDirectory, 'out', 'shards', String(shard), RESULTS_FILE_NAME);
    if (!existsSync(path))
      return { ok: false, reason: `${path} does not exist; nothing is applied.` };
    reports.push(readFileSync(path, 'utf8'));
  }
  let results: SuiteResults;
  try {
    results = mergeSuiteResults(reports);
  } catch (error) {
    return {
      ok: false,
      reason: `A shard's report is not a complete Playwright report; nothing is applied (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
  return {
    ok: true,
    run: {
      exitCode: record.exitCode,
      sha: record.sha,
      runDirectory: artifactDirectory,
      acceptBehaviouralFailures: options.accept,
      applyBelowThreshold: options.applyBelowThreshold ?? false,
      forwarded: [],
      componentScope: 'all',
      results,
      hostLoad: record.hostLoad,
    },
  };
}

function optionValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

async function render(argv: readonly string[]): Promise<number> {
  const refusal = renderRefusal(environmentConfiguration().cinderTestComponents);
  if (refusal !== undefined) throw new Error(refusal);
  const { shard, total } = parseShardArgument(
    argv.find((argument) => argument.startsWith('--shard=')),
  );
  const outDirectory = optionValue(argv, '--out');
  if (outDirectory === undefined) throw new Error('render needs --out <directory>.');
  const run = await startRendererRun('update', [`--shard=${shard}/${total}`]);
  const source = join(run.runDirectory, 'out');
  // The baselines, the list, the report and the manifest: Playwright's test results are left
  // behind, since the merge reads none of them and they would multiply each artifact's size.
  mkdirSync(outDirectory, { recursive: true });
  for (const name of ['linux', REGENERATED, RESULTS_FILE_NAME, MANIFEST]) {
    if (existsSync(join(source, name)))
      cpSync(join(source, name), join(outDirectory, name), { recursive: true });
  }
  const record: ShardRecord = {
    shard,
    total,
    sha: run.sha,
    exitCode: run.exitCode,
    componentScope: run.componentScope,
    hostLoad: run.hostLoad,
  };
  writeFileSync(join(outDirectory, SHARD_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(
    `Shard ${shard} of ${total} exited ${run.exitCode}; output in ${outDirectory}.\n`,
  );
  // Exit 0 whenever the suite left a report, so the merge sees and judges every shard.
  return existsSync(join(source, RESULTS_FILE_NAME)) ? 0 : run.exitCode || 1;
}

async function merge(argv: readonly string[]): Promise<number> {
  const inDirectory = optionValue(argv, '--in');
  const outDirectory = optionValue(argv, '--out');
  const sha = optionValue(argv, '--sha');
  if (!inDirectory || !outDirectory || !sha) {
    throw new Error('merge needs --in <directory> --out <directory> --sha <sha>.');
  }
  const result = await mergeShards({ inDirectory, outDirectory, sha });
  if (!result.ok) {
    process.stderr.write(`Nothing was merged: ${result.reason}\n`);
    return 1;
  }
  process.stdout.write(
    `Merged every shard of ${sha} (combined exit code ${result.exitCode}) into ${outDirectory}.\n`,
  );
  return 0;
}

async function apply(argv: readonly string[]): Promise<number> {
  const runId = argv.find((argument) => !argument.startsWith('--'));
  if (runId === undefined || !/^\d+$/.test(runId)) {
    throw new Error(
      'apply needs the baseline-refresh.yml run id: apply <run id> [--accept-behavioural-failures] [--apply-below-threshold].',
    );
  }
  const artifactDirectory = await createRunDirectory(`corvidae-baselines-ci-${runId}-`);
  const download = Bun.spawnSync(
    ['gh', 'run', 'download', runId, '-n', `baseline-refresh-${runId}`, '-D', artifactDirectory],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  if (download.exitCode !== 0) throw new Error(`gh run download exited ${download.exitCode}.`);
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim();
  const built = appliedRunFromArtifact(artifactDirectory, {
    head,
    accept: argv.includes('--accept-behavioural-failures'),
    applyBelowThreshold: argv.includes('--apply-below-threshold'),
  });
  if (!built.ok) {
    process.stderr.write(`${built.reason}\n`);
    return 1;
  }
  process.stdout.write(`Applying the CI refresh of ${built.run.sha} from ${artifactDirectory}.\n`);
  return applyUpdateRun(built.run, workingTreeTarget(artifactDirectory), terminalOutput);
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const commands: Record<string, (argv: readonly string[]) => Promise<number>> = {
    render,
    merge,
    apply,
  };
  const run = command === undefined ? undefined : commands[command];
  try {
    if (run === undefined) throw new Error('Usage: refresh-baselines-ci.ts render|merge|apply …');
    process.exitCode = await run(rest);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
