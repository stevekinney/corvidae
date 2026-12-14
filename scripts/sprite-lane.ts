#!/usr/bin/env bun
/**
 * Sprite lane: run the heavy root stages on a disposable Fly.io Sprite instead of this host, so they
 * stop heating it and contending with every other session here. The default stage is the
 * isolated test lane (`test:slow`, the `*.slow.test.ts` and `*.integration.test.ts` files); the
 * others are in `ROUTED_STAGES`.
 *
 * Usage (from a checkout; wrap it in `with-turborepo-cache` to share the remote cache):
 *   bun scripts/sprite-lane.ts [--stage <stage>] [--commit <sha>] [--concurrency <n>]
 *       [--repeat <n>] [--force] [--keep] [--json] [--background] [-- <stage arguments>]
 *   bun scripts/sprite-lane.ts --route <stage> -- <local command>
 *
 * `--background` queues the run as a Pueue task in this checkout (group `corvidae-sprite`, no
 * limit on parallel tasks) pinned to the commit it resolves now, prints the task id and returns.
 * Pueue's daemon owns the hours of waiting, so a session that restarts can still follow the run
 * (`pueue follow <id>`) and read how it ended (`bun scripts/worktree/pueue.ts result <id>`, which
 * exits with the run's code; `pueue wait` does not). The queued task's environment leaves out
 * variables named like credentials (`secretNames`), so a background run does not read the
 * Turborepo remote cache.
 *
 * `--route` is what each routed root script runs (`"validate": "bun scripts/sprite-lane.ts --route
 * validate -- bun run validate:local"`): under `CI=true` or `CORVIDAE_RUN_LOCALLY=1` it runs the
 * local command, and otherwise it runs the stage on a Sprite at `HEAD`, refusing when `HEAD` is
 * dirty or not pushed. Before each Sprite it destroys runner Sprites (`corvidae-lane-*`) whose
 * name's expiry has passed, which a killed session left behind (`spriteName`, `leakedSprites`).
 *
 * It creates one Sprite, clones the repository's `origin` at `--commit` (default: `origin/main`,
 * so the commit must be pushed), installs what the lane needs, checks that the Sprite matches the
 * GitHub Actions runner `main.yml` uses (see `RUNNER_PARITY`), and runs the lane `--repeat` times
 * (default 1). A `test:slow` run mirrors `main.yml`'s `tests-slow` job: the root `test:slow` script with
 * `--continue` and Ventriloquist excluded, then Ventriloquist alone at concurrency 1. The one
 * difference is `--concurrency` (default: 2 on an 8 GiB Sprite, 4 on 16 GiB): the root script runs one task at a time because this
 * host is shared, and a Sprite runs nothing else.
 *
 * With `TURBO_TOKEN` and `TURBO_TEAM` set, the run reads and writes the Turborepo remote cache that
 * CI shares. The token goes to the Sprite on standard input and lives only in the run's
 * environment: it is never on a command line or written to the Sprite's disk. `--force` executes
 * every task instead of replaying the cache (use it with `--repeat` to measure stability).
 *
 * Each run's log and result land in `tmp/sprite-lane/<sprite>/<run>/` under the
 * main checkout. The Sprite is destroyed at the end, whatever happened, unless `--keep` is given.
 * Requires the `sprite` command line, signed in (`sprite org list`).
 *
 * Exit codes: 0 every run passed, 1 a run failed or the Sprite could not be prepared, 2 invalid
 * usage.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  defaultRunner,
  parseOptions,
  type Runner,
  shellQuote,
  UsageError,
} from './chef/process-runner.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';
import { Pueue, PueueUnavailable, taskLabel } from './worktree/pueue.ts';

/**
 * What the Sprite must match: the GitHub Actions `ubuntu-latest` image `main.yml` runs on (the
 * runner image's "Ubuntu 26.04" readme: Ubuntu 26.04, PostgreSQL 18.7, Node.js 24.22.3). A
 * replayed cache entry carries no record of the machine that produced it, so a Sprite that
 * drifted from the runner could vouch for results CI would not reproduce. Update these together
 * with the runner image.
 */
export const RUNNER_PARITY = { os: '26.04', postgresMajor: '18', nodeMajor: '24' } as const;

/** The workspace `main.yml` runs separately, alone, after the rest of the lane. */
const SEPARATE_WORKSPACE = '@lostgradient/ventriloquist';
/** Remote layout: everything the runner writes on the Sprite lives under this directory. */
const LANE = '$HOME/lane';
/** The Sprite user's home directory, where `sprite exec --file` uploads go. */
const SPRITE_HOME = '/home/sprite';
const UPLOADED_SETUP = 'sprite-lane-setup.sh';
const UPLOADED_RUN = 'sprite-lane-run.sh';
/** How long one wait call lasts on the Sprite before it reports `pending` and is reissued. */
const WAIT_ROUNDS = 40;
const WAIT_ROUND_SECONDS = 15;
/** The encoded bytes fetched per call, below the ~64 KB that `sprite exec` returns reliably. */
const TRANSFER_CHUNK_BYTES = 48 * 1024;
const TRANSFER_ATTEMPTS = 4;
/** Wait calls in a row that may fail to connect before the run is reported lost. */
const CONNECTION_FAILURES_ALLOWED = 5;
/** A run still unfinished after this many wait calls (about four hours) is reported as stalled. */
const WAIT_CALLS_ALLOWED = 24;

/**
 * The root scripts that run on a Sprite by default (`--route`), and that `--stage` accepts. Each is
 * a `package.json` wrapper around its `<stage>:local` script. The Chromium fixture suite is not one:
 * its screenshot baselines reproduce only on the arm64 GitHub runner, and a Sprite is x86_64.
 */
export const ROUTED_STAGES = [
  'test:slow',
  'validate',
  'harden',
  'test:browser:interborough',
] as const;
type Stage = (typeof ROUTED_STAGES)[number];

const SPRITE_PREFIX = 'corvidae-lane-';
/**
 * When `--concurrency` is not given, the lane's task count follows the Sprite's memory, which is
 * 8 GiB on some Sprites and 16 GiB on others. A Sprite that runs out of memory restarts and kills
 * the run, so the count is set by memory, not by its eight vCPUs. Measured on the isolated lane at
 * `3ff56b6f56`, one task at a time: the machine peaked at 4.7 GiB; the largest workspaces were
 * Interborough 3.1, Playground 2.2, Weft 1.9 and Bureau 1.6. Two tasks fit in 8 GiB and four in
 * 16. At eight tasks, both an 8 GiB Sprite and the lane's peaks overlapping killed runs.
 */
const MEMORY_CONCURRENCY = `$(awk '/^MemTotal:/ { gib = $2 / 1048576; print (gib >= 15 ? 4 : 2) }' /proc/meminfo)`;
/** Time allowed for creating and setting up a Sprite, on top of its runs. */
const SETUP_ALLOWANCE_MILLISECONDS = 60 * 60_000;

export interface SpriteLaneOptions {
  /** The root script to run; `test:slow` mirrors `main.yml`'s `tests-slow` job. */
  stage: Stage;
  /** Arguments passed on to the stage's script, as `bun run <stage> <arguments>` would. */
  stageArguments: string[];
  commit: string | undefined;
  /** Turborepo tasks at once; `undefined` sets it from the Sprite's memory (`MEMORY_CONCURRENCY`). */
  concurrency: number | undefined;
  repeat: number;
  force: boolean;
  keep: boolean;
  json: boolean;
}

export interface Versions {
  os: string;
  postgres: string;
  node: string;
  bun: string;
  /** The effective capability set a stage runs with, as `/proc/self/status` prints it. */
  capabilities: string;
  /** The HTTP status of the Sprite's Tasks API, whose hold keeps a run from being paused. */
  tasks: string;
}

interface RunResult {
  label: string;
  mainExit: number;
  separateExit: number;
  mainSeconds: number;
  separateSeconds: number;
  /** Tasks Turborepo replayed and the total, from the lane's summary line. */
  cached: number | undefined;
  total: number | undefined;
  directory: string;
}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(value)) throw new UsageError(`--${name} must be a positive integer.`);
  return Number(value);
}

function parseStage(value: string | undefined): Stage {
  if (value === undefined) return 'test:slow';
  const stage = ROUTED_STAGES.find((candidate) => candidate === value);
  if (stage === undefined) {
    throw new UsageError(`--stage must be one of ${ROUTED_STAGES.join(', ')}.`);
  }
  return stage;
}

export function parseSpriteLaneOptions(argv: string[]): SpriteLaneOptions {
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  const parsed = parseOptions(options, {
    values: ['commit', 'concurrency', 'repeat', 'stage'],
    flags: ['force', 'keep', 'json'],
  });
  if (parsed.positionals.length > 0) {
    throw new UsageError(`Unexpected argument ${parsed.positionals[0]}.`);
  }
  const commit = parsed.values['commit'];
  if (commit !== undefined && !/^[0-9a-f]{7,40}$/.test(commit)) {
    throw new UsageError('--commit must be a commit SHA.');
  }
  return {
    stage: parseStage(parsed.values['stage']),
    stageArguments: separator === -1 ? [] : argv.slice(separator + 1),
    commit,
    concurrency:
      parsed.values['concurrency'] === undefined
        ? undefined
        : positiveInteger('concurrency', parsed.values['concurrency'], 1),
    repeat: positiveInteger('repeat', parsed.values['repeat'], 1),
    force: parsed.flags.has('force'),
    keep: parsed.flags.has('keep'),
    json: parsed.flags.has('json'),
  };
}

/**
 * The lane's main command: the root `test:slow` script at `concurrency`, with the separate
 * workspace excluded. The script is read rather than copied so the two cannot drift; it must name
 * `--concurrency=1` exactly once, or this refuses.
 */
export function mainLaneCommand(
  rootScript: string,
  concurrency: number | undefined,
  force: boolean,
): string {
  const occurrences = rootScript.split('--concurrency=1').length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `the root test:slow script must contain --concurrency=1 exactly once, found ${occurrences}: ${rootScript}`,
    );
  }
  // `$LANE_CONCURRENCY` is set by the run script from the Sprite's memory; the shell expands it.
  const count = concurrency === undefined ? '$LANE_CONCURRENCY' : String(concurrency);
  const command = rootScript.replace('--concurrency=1', `--concurrency=${count}`);
  return [command, '--continue', shellQuote(`--filter=!${SEPARATE_WORKSPACE}`)]
    .concat(force ? ['--force'] : [])
    .join(' ');
}

/** The command `main.yml` runs after the lane: the separate workspace alone. */
export function separateLaneCommand(force: boolean): string {
  return [
    'turbo run test:slow --concurrency=1',
    shellQuote(`--filter=${SEPARATE_WORKSPACE}`),
    ...(force ? ['--force'] : []),
  ].join(' ');
}

/**
 * The two shell lines a run executes. Plain `test:slow` is the `main.yml` mirror at `concurrency`;
 * every other stage, or `test:slow` with arguments, is `bun run <stage> <arguments>`, which on the
 * Sprite (`CI=true`) runs the stage's local script. The second line is then a no-op.
 */
export function stageCommands(
  options: Pick<SpriteLaneOptions, 'stage' | 'stageArguments' | 'concurrency' | 'force'>,
  rootScript: string,
): { main: string; separate: string } {
  if (options.stage === 'test:slow' && options.stageArguments.length === 0) {
    return {
      main: mainLaneCommand(rootScript, options.concurrency, options.force),
      separate: separateLaneCommand(options.force),
    };
  }
  // Turborepo reads `TURBO_FORCE` as `--force`, so a forced run of any stage executes every task.
  const command = ['bun', 'run', options.stage, ...options.stageArguments].map(shellQuote);
  return {
    main: [...(options.force ? ['TURBO_FORCE=true'] : []), ...command].join(' '),
    separate: 'true',
  };
}

export type RouteDecision =
  { kind: 'local' } | { kind: 'sprite'; commit: string } | { kind: 'refuse'; reason: string };

/**
 * Where a routed stage runs. Locally under `CI=true` (GitHub Actions, and the Sprite itself, whose
 * `env.sh` sets it) or `CORVIDAE_RUN_LOCALLY=1`; otherwise on a Sprite at `HEAD`, which must be
 * committed and pushed, because the Sprite clones `origin` and would otherwise test other code.
 */
export function decideRoute(input: {
  environment: Record<string, string | undefined>;
  spriteAvailable: boolean;
  status: string;
  head: string;
  pushed: boolean;
}): RouteDecision {
  if (input.environment['CI'] === 'true' || input.environment['CORVIDAE_RUN_LOCALLY'] === '1') {
    return { kind: 'local' };
  }
  const local = 'or set CORVIDAE_RUN_LOCALLY=1 to run it on this machine';
  if (!input.spriteAvailable) {
    return {
      kind: 'refuse',
      reason: `the sprite command line is not signed in (sprite org list); sign in, ${local}`,
    };
  }
  if (input.status.trim() !== '') {
    return {
      kind: 'refuse',
      reason: `the working tree has changes a Sprite would not see; commit and push them, ${local}`,
    };
  }
  if (!input.pushed) {
    return {
      kind: 'refuse',
      reason: `HEAD ${input.head.slice(0, 10)} is not on origin; push it, ${local}`,
    };
  }
  return { kind: 'sprite', commit: input.head };
}

/**
 * The name of a runner Sprite. It carries the time past which no live run can still need it, as
 * `-x<seconds since the epoch, base 36>`: setup plus `repeat` runs at the longest a run may wait.
 * A `--keep` Sprite has no expiry, so the sweep never takes it.
 */
export function spriteName(
  commit: string,
  suffix: string,
  options: Pick<SpriteLaneOptions, 'repeat' | 'keep'>,
  now: number,
): string {
  const base = `${SPRITE_PREFIX}${commit.slice(0, 10)}-${suffix}`;
  if (options.keep) return `${base}-keep`;
  const runMilliseconds = WAIT_CALLS_ALLOWED * WAIT_ROUNDS * WAIT_ROUND_SECONDS * 1000;
  const expiry = now + SETUP_ALLOWANCE_MILLISECONDS + options.repeat * runMilliseconds;
  return `${base}-x${Math.ceil(expiry / 1000).toString(36)}`;
}

/**
 * The runner Sprites in a `sprite api /v1/sprites` listing whose expiry has passed: a session that
 * created one was killed before it could destroy it. Age alone is no evidence: a long `--repeat`
 * run is live past any fixed age, and a `--keep` Sprite or one without an expiry is never taken.
 */
export function leakedSprites(listing: string, now: number): string[] {
  let data: unknown;
  try {
    data = (JSON.parse(listing) as { data?: unknown }).data;
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry: { name?: unknown }) => {
    if (typeof entry.name !== 'string' || !entry.name.startsWith(SPRITE_PREFIX)) return [];
    const expiry = /-x([0-9a-z]+)$/.exec(entry.name)?.[1];
    return expiry !== undefined && Number.parseInt(expiry, 36) * 1000 < now ? [entry.name] : [];
  });
}

/**
 * The Sprite's setup script: clone at the commit, the pinned Bun, PostgreSQL, `lsof` (the
 * worktree tools' integration tests call it), Chromium, then one `SPRITE_LANE versions` line.
 * `node` and `bun` on a Sprite are nvm wrapper scripts, so `env.sh` puts the real binaries first.
 */
export function setupScript(repository: string, commit: string, bunVersion: string): string {
  return `#!/bin/bash
set -euo pipefail
mkdir -p ${LANE}/runs
exec 3>&1 >${LANE}/setup.log 2>&1
trap 'status=$?; [ "$status" -eq 0 ] || { tail -n 40 ${LANE}/setup.log >&3; echo "SPRITE_LANE setup-failed $status" >&3; }' EXIT
cd "$HOME"
git clone --quiet --filter=blob:none ${shellQuote(repository)} corvidae
cd corvidae
git checkout --quiet ${shellQuote(commit)}
if [ "$(bun --version 2>/dev/null || true)" != ${shellQuote(bunVersion)} ]; then
  curl -fsSL https://bun.sh/install | bash -s ${shellQuote(`bun-v${bunVersion}`)}
fi
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql lsof
# The lane starts its own disposable clusters; the packaged service only holds the port.
sudo systemctl disable --now postgresql || true
bun_binary=$( { [ -x "$HOME/.bun/bin/bun" ] && [ "$("$HOME/.bun/bin/bun" --version)" = ${shellQuote(bunVersion)} ] && echo "$HOME/.bun/bin/bun"; } || bun -e 'console.log(process.execPath)')
node_binary=$(node -p 'process.execPath')
postgres_bin=$(ls -d /usr/lib/postgresql/*/bin | tail -n 1)
# Export only what CI's runner also sets: a variable turbo.json hashes (CORVIDAE_NODE_BINARY is one)
# would give every task a different cache key from CI's. The real node is found first on PATH.
cat > ${LANE}/env.sh <<ENVIRONMENT
export PATH="$HOME/corvidae/node_modules/.bin:$(dirname "$bun_binary"):$(dirname "$node_binary"):$postgres_bin:\\$PATH"
export CI=true
ENVIRONMENT
. ${LANE}/env.sh
bun install --frozen-lockfile
bunx playwright install --with-deps chromium
. /etc/os-release
capabilities=$(${DROP_CAPABILITIES} awk '/^CapEff/ {print $2}' /proc/self/status)
tasks=$(curl -s -o /dev/null -w '%{http_code}' --unix-socket /.sprite/api.sock http://sprite/v1/tasks || echo 000)
echo "SPRITE_LANE versions os=$VERSION_ID postgres=$("$postgres_bin/postgres" --version | awk '{print $3}') node=$(node --version | tr -d v) bun=$(bun --version) capabilities=$capabilities tasks=$tasks" >&3
`;
}

/**
 * Drops every Linux capability for what follows. The Sprite's `sprite` user, though not root,
 * holds ambient capabilities including `CAP_DAC_OVERRIDE`, so it ignores file permissions: a test
 * that makes a directory read-only and expects a write to fail passed on CI and failed here. The
 * GitHub runner's user has none, so the stage runs with none.
 */
/** A shell function that calls the Sprite's own Tasks API, which keeps a Sprite from pausing. */
export const SPRITE_TASK_FUNCTION =
  'sprite_task() { curl -s -o /dev/null --unix-socket /.sprite/api.sock -H "Content-Type: application/json" "$@"; }';

export const DROP_CAPABILITIES =
  'setpriv --inh-caps=-all --ambient-caps=-all --bounding-set=-all --';

/**
 * The script one run executes, detached on the Sprite. It writes `<run>/log`, then `<run>/done`
 * last, so `done` existing means the log is complete. (The isolated lane writes no JUnit reports:
 * `bun-test-selected.ts` runs it, and only the fast lanes' `bun-test-junit.ts` writes them.)
 */
export function runScript(mainCommand: string, separateCommand: string): string {
  return `#!/bin/bash
label=$1
export directory=${LANE}/runs/$label
mkdir -p "$directory"
export LANE_CONCURRENCY=${MEMORY_CONCURRENCY}
# The wait reads this to tell a run that is still going from one a Sprite restart killed.
echo $$ > "$directory/pid"
# A Sprite pauses about 30 seconds after its last activity, and a cold pause kills every process;
# a detached run is not activity. A Tasks API hold keeps it running: each hold lasts at most an
# hour, so this one expires in five minutes and a heartbeat renews it every minute until exit.
${SPRITE_TASK_FUNCTION}
task="lane-$label"
sprite_task -X POST http://sprite/v1/tasks -d "{\\"name\\":\\"$task\\",\\"expire\\":\\"5m\\"}"
( while sleep 60; do sprite_task -X PUT "http://sprite/v1/tasks/$task" -d '{"expire":"5m"}'; done ) &
heartbeat=$!
trap 'kill "$heartbeat" 2>/dev/null; sprite_task -X DELETE "http://sprite/v1/tasks/$task"' EXIT
. ${LANE}/env.sh
cd "$HOME/corvidae"
# A run starts from no local cache, so only the remote cache (when it is configured) can replay.
rm -rf .turbo/cache
rm -f "$directory/fields"
${DROP_CAPABILITIES} bash -s > "$directory/log" 2>&1 <<'STAGE'
start=$(date +%s)
bun install --frozen-lockfile
${mainCommand}
main_exit=$?
middle=$(date +%s)
${separateCommand}
separate_exit=$?
end=$(date +%s)
echo "$main_exit $separate_exit $((middle - start)) $((end - middle))" > "$directory/fields"
STAGE
# A stage that died before it recorded its result is a failure, not a missing answer.
[ -f "$directory/fields" ] || echo "125 125 0 0" > "$directory/fields"
mv "$directory/fields" "$directory/done"
`;
}

/**
 * The launcher: read the cache credentials from standard input, then start the run in its own
 * session and return at once, so the run never depends on the `sprite exec` session that started
 * it.
 */
export function launchCommand(label: string): string {
  return [
    'IFS= read -r TURBO_TOKEN || true',
    'IFS= read -r TURBO_TEAM || true',
    'if [ -n "$TURBO_TOKEN" ]; then export TURBO_TOKEN TURBO_TEAM; else unset TURBO_TOKEN TURBO_TEAM; fi',
    `setsid nohup ${LANE}/run.sh ${shellQuote(label)} </dev/null >/dev/null 2>&1 &`,
    'echo SPRITE_LANE launched',
    // One command per line: `&` already ends a command, and `&;` is a shell syntax error.
  ].join('\n');
}

/** One bounded wait on the Sprite: `done <fields>` when the run finished, else `pending`. */
export function waitCommand(label: string): string {
  const done = `${LANE}/runs/${label}/done`;
  const pid = `${LANE}/runs/${label}/pid`;
  // A Sprite can restart under a detached run (2026-11-29: a run's processes vanished mid-test,
  // its filesystem kept, and the next process id was 206), leaving no done file. A run whose
  // recorded process is gone, with still no done file after that check, has died.
  const finished = `if [ -f ${done} ]; then echo "SPRITE_LANE done $(cat ${done})"; exit 0; fi`;
  return `for round in $(seq 1 ${WAIT_ROUNDS}); do ${finished}; if [ -f ${pid} ] && ! kill -0 "$(cat ${pid})" 2>/dev/null; then ${finished}; echo SPRITE_LANE died; exit 0; fi; sleep ${WAIT_ROUND_SECONDS}; done; echo SPRITE_LANE pending`;
}

/** The `SPRITE_LANE <kind> …` line of a command's standard output. */
export function marker(stdout: string, kind: string): string | undefined {
  const prefix = `SPRITE_LANE ${kind}`;
  const line = stdout.split('\n').find((candidate) => candidate.startsWith(prefix));
  return line?.slice(prefix.length).trim();
}

export function parseVersions(fields: string): Versions {
  const values = new Map(
    fields.split(' ').map((field) => field.split('=', 2) as [string, string | undefined]),
  );
  const read = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value === '')
      throw new Error(`the Sprite reported no ${name} version: ${fields}`);
    return value;
  };
  return {
    os: read('os'),
    postgres: read('postgres'),
    node: read('node'),
    bun: read('bun'),
    capabilities: read('capabilities'),
    tasks: read('tasks'),
  };
}

/** Each way the Sprite differs from the runner and the pinned Bun; empty when it matches. */
export function parityProblems(versions: Versions, bunVersion: string): string[] {
  const problems: string[] = [];
  const major = (version: string): string => version.split('.')[0] ?? '';
  if (versions.os !== RUNNER_PARITY.os) {
    problems.push(`Ubuntu ${versions.os}, but the runner is Ubuntu ${RUNNER_PARITY.os}`);
  }
  if (major(versions.postgres) !== RUNNER_PARITY.postgresMajor) {
    problems.push(
      `PostgreSQL ${versions.postgres}, but the runner has PostgreSQL ${RUNNER_PARITY.postgresMajor}`,
    );
  }
  if (major(versions.node) !== RUNNER_PARITY.nodeMajor) {
    problems.push(
      `Node.js ${versions.node}, but the runner has Node.js ${RUNNER_PARITY.nodeMajor}`,
    );
  }
  if (versions.bun !== bunVersion) {
    problems.push(`Bun ${versions.bun}, but package.json pins ${bunVersion}`);
  }
  if (!/^0+$/.test(versions.capabilities)) {
    problems.push(
      `a stage would run with Linux capabilities ${versions.capabilities}, but the runner's user has none`,
    );
  }
  if (versions.tasks !== '200') {
    problems.push(
      `the Sprite's Tasks API answered ${versions.tasks}, so nothing would keep a detached run from being paused and killed`,
    );
  }
  return problems;
}

/** The fields of a run's `done` file: two exit codes, then two durations in seconds. */
export function parseDone(fields: string): [number, number, number, number] {
  const numbers = fields.split(' ').map(Number);
  if (numbers.length !== 4 || numbers.some((value) => !Number.isInteger(value))) {
    throw new Error(`unreadable run result: ${fields}`);
  }
  return numbers as [number, number, number, number];
}

/** The lane's `Cached: <n> cached, <total> total` line; the main lane's summary is the largest. */
export function parseCacheSummary(log: string): { cached: number; total: number } | undefined {
  const plain = stripVTControlCharacters(log);
  let best: { cached: number; total: number } | undefined;
  for (const match of plain.matchAll(/^\s*Cached:\s+(\d+) cached, (\d+) total/gm)) {
    const summary = { cached: Number(match[1]), total: Number(match[2]) };
    if (best === undefined || summary.total > best.total) best = summary;
  }
  return best;
}

export interface SpriteLaneContext {
  runner: Runner;
  /** The repository's clone URL, the commit, the pinned Bun version and the root script. */
  repository: string;
  commit: string;
  bunVersion: string;
  rootScript: string;
  /** Where each run's files go, created as needed. */
  outputDirectory: string;
  /** The remote cache credentials, or `undefined` to run without the remote cache. */
  cache: { token: string; team: string } | undefined;
  spriteName: string;
  /** Writes a temporary file and returns its path (the runner uploads scripts from files). */
  writeTemporary: (name: string, contents: string) => string;
  progress: (line: string) => void;
}

export interface SpriteLaneResult {
  code: number;
  sprite: string;
  commit: string;
  versions: Versions | undefined;
  runs: RunResult[];
  problems: string[];
  destroyed: boolean;
}

function exec(
  context: SpriteLaneContext,
  command: string,
  options: { files?: [string, string][]; input?: string } = {},
): { code: number; stdout: string; stderr: string } {
  const files = (options.files ?? []).flatMap(([source, destination]) => [
    '--file',
    `${source}:${destination}`,
  ]);
  return context.runner(
    ['sprite', 'exec', '-s', context.spriteName, ...files, '--', 'bash', '-c', command],
    options.input === undefined ? {} : { input: options.input },
  );
}

function waitForRun(context: SpriteLaneContext, label: string): string {
  let failures = 0;
  for (let call = 0; call < WAIT_CALLS_ALLOWED; call += 1) {
    const result = exec(context, waitCommand(label));
    const done = marker(result.stdout, 'done');
    if (done !== undefined) return done;
    if (marker(result.stdout, 'died') !== undefined) {
      throw new Error(
        `${label} died: its process is gone and it recorded no result (the Sprite may have restarted)`,
      );
    }
    if (marker(result.stdout, 'pending') !== undefined) {
      failures = 0;
      continue;
    }
    failures += 1;
    if (failures > CONNECTION_FAILURES_ALLOWED) {
      throw new Error(`lost the Sprite while waiting for ${label}: ${result.stderr.trim()}`);
    }
  }
  throw new Error(
    `${label} is still running after ${WAIT_CALLS_ALLOWED} wait calls; it is stalled`,
  );
}

/** Read one chunk of an encoded file: `size` bytes from `offset`, with the command's result. */
function chunkCommand(path: string, offset: number, size: number): string {
  return `tail -c +${offset + 1} ${path} | head -c ${size}`;
}

/** Encode a file for chunked transfer, and print its encoded length and the original's digest. */
function encodeCommand(path: string): string {
  return `gzip -c ${path} | base64 -w0 > ${path}.b64 && echo "SPRITE_LANE encoded $(wc -c < ${path}.b64) $(sha256sum ${path} | cut -d' ' -f1)"`;
}

/**
 * Copy a file off the Sprite. `sprite exec` drops the connection on a large standard output (a
 * 4 MB log came back empty with "connection closed", and anything above about 64 KB failed some
 * of the time), so the file goes gzipped and base64-encoded in `TRANSFER_CHUNK_BYTES` pieces, each
 * retried, and the result is checked against the original's SHA-256.
 */
function fetchFile(context: SpriteLaneContext, path: string): Buffer {
  const encoded = marker(exec(context, encodeCommand(path)).stdout, 'encoded');
  const [lengthText, digest] = encoded?.split(' ') ?? [];
  const length = Number(lengthText);
  if (!Number.isInteger(length) || digest === undefined) {
    throw new Error(`could not encode ${path} on the Sprite`);
  }
  const pieces: string[] = [];
  for (let offset = 0; offset < length; offset += TRANSFER_CHUNK_BYTES) {
    const size = Math.min(TRANSFER_CHUNK_BYTES, length - offset);
    let piece: string | undefined;
    for (let attempt = 0; attempt < TRANSFER_ATTEMPTS && piece === undefined; attempt += 1) {
      const result = exec(context, chunkCommand(`${path}.b64`, offset, size));
      if (result.code === 0 && result.stdout.length === size) piece = result.stdout;
    }
    if (piece === undefined) throw new Error(`could not copy ${path} off the Sprite at ${offset}`);
    pieces.push(piece);
  }
  const contents = Buffer.from(Bun.gunzipSync(Buffer.from(pieces.join(''), 'base64')));
  if (createHash('sha256').update(contents).digest('hex') !== digest) {
    throw new Error(`${path} changed in transfer from the Sprite`);
  }
  return contents;
}

/** Copy whatever log a failed run left, best effort: the failure is reported either way. */
function savePartialLog(context: SpriteLaneContext, label: string): void {
  try {
    const directory = join(context.outputDirectory, label);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'log'), fetchFile(context, `${LANE}/runs/${label}/log`));
    context.progress(`sprite-lane: saved ${label}'s partial log to ${join(directory, 'log')}`);
  } catch {
    context.progress(`sprite-lane: could not copy ${label}'s partial log`);
  }
}

function collectRun(context: SpriteLaneContext, label: string, fields: string): RunResult {
  const [mainExit, separateExit, mainSeconds, separateSeconds] = parseDone(fields);
  const directory = join(context.outputDirectory, label);
  mkdirSync(directory, { recursive: true });
  const log = fetchFile(context, `${LANE}/runs/${label}/log`).toString('utf8');
  writeFileSync(join(directory, 'log'), log);
  const summary = parseCacheSummary(log);
  const result: RunResult = {
    label,
    mainExit,
    separateExit,
    mainSeconds,
    separateSeconds,
    cached: summary?.cached,
    total: summary?.total,
    directory,
  };
  writeFileSync(join(directory, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

function prepare(context: SpriteLaneContext, options: SpriteLaneOptions): Versions {
  const created = context.runner(['sprite', 'create', context.spriteName]);
  if (created.code !== 0) {
    throw new Error(`could not create Sprite ${context.spriteName}: ${created.stderr.trim()}`);
  }
  const setupFile = context.writeTemporary(
    'setup.sh',
    setupScript(context.repository, context.commit, context.bunVersion),
  );
  const commands = stageCommands(options, context.rootScript);
  const runFile = context.writeTemporary('run.sh', runScript(commands.main, commands.separate));
  context.progress(`sprite-lane: preparing ${context.spriteName} at ${context.commit}`);
  const setup = exec(
    context,
    // Uploads land in the home directory, which exists, and an upload keeps no execute bit.
    `mkdir -p ${LANE} && mv "$HOME/${UPLOADED_SETUP}" ${LANE}/setup.sh && mv "$HOME/${UPLOADED_RUN}" ${LANE}/run.sh && chmod +x ${LANE}/setup.sh ${LANE}/run.sh && ${LANE}/setup.sh`,
    {
      files: [
        [setupFile, `${SPRITE_HOME}/${UPLOADED_SETUP}`],
        [runFile, `${SPRITE_HOME}/${UPLOADED_RUN}`],
      ],
    },
  );
  const fields = marker(setup.stdout, 'versions');
  if (setup.code !== 0 || fields === undefined) {
    throw new Error(`the Sprite's setup failed (exit ${setup.code}):\n${setup.stdout.trim()}`);
  }
  return parseVersions(fields);
}

/** Run the lane on a fresh Sprite; the Sprite is destroyed at the end unless `keep` is set. */
export function runSpriteLane(
  context: SpriteLaneContext,
  options: SpriteLaneOptions,
): SpriteLaneResult {
  const result: SpriteLaneResult = {
    code: 1,
    sprite: context.spriteName,
    commit: context.commit,
    versions: undefined,
    runs: [],
    problems: [],
    destroyed: false,
  };
  try {
    result.versions = prepare(context, options);
    result.problems = parityProblems(result.versions, context.bunVersion);
    if (result.problems.length > 0) return result;
    const credentials =
      context.cache === undefined ? '\n\n' : `${context.cache.token}\n${context.cache.team}\n`;
    for (let index = 1; index <= options.repeat; index += 1) {
      const label = `run-${index}`;
      context.progress(`sprite-lane: ${label} of ${options.repeat} started`);
      const launched = exec(context, launchCommand(label), { input: credentials });
      if (marker(launched.stdout, 'launched') === undefined) {
        throw new Error(`could not start ${label}: ${launched.stderr.trim()}`);
      }
      let fields: string;
      try {
        fields = waitForRun(context, label);
      } catch (error) {
        // A run that died or was lost still leaves a partial log; copy it before the Sprite goes.
        savePartialLog(context, label);
        throw error;
      }
      const run = collectRun(context, label, fields);
      result.runs.push(run);
      context.progress(
        `sprite-lane: ${label} exit ${run.mainExit}/${run.separateExit} in ${run.mainSeconds}s + ${run.separateSeconds}s` +
          (run.total === undefined ? '' : `, ${run.cached} of ${run.total} tasks from cache`),
      );
    }
    result.code = result.runs.every((run) => run.mainExit === 0 && run.separateExit === 0) ? 0 : 1;
    return result;
  } catch (error) {
    result.problems.push(error instanceof Error ? error.message : String(error));
    return result;
  } finally {
    if (!options.keep) {
      result.destroyed =
        context.runner(['sprite', 'destroy', context.spriteName, '--force']).code === 0;
      if (!result.destroyed) result.problems.push(`could not destroy Sprite ${context.spriteName}`);
    }
  }
}

export function summarizeSpriteLane(result: SpriteLaneResult): string[] {
  const lines = [`sprite-lane: ${result.sprite} at ${result.commit}`];
  if (result.versions !== undefined) {
    const { os, postgres, node, bun } = result.versions;
    lines.push(`  Ubuntu ${os}, PostgreSQL ${postgres}, Node.js ${node}, Bun ${bun}`);
  }
  for (const run of result.runs) {
    const cache = run.total === undefined ? '' : `, ${run.cached}/${run.total} cached`;
    lines.push(
      `  ${run.label}: lane exit ${run.mainExit} (${run.mainSeconds}s), ${SEPARATE_WORKSPACE} exit ${run.separateExit} (${run.separateSeconds}s)${cache}: ${run.directory}`,
    );
  }
  for (const problem of result.problems) lines.push(`  problem: ${problem}`);
  lines.push(result.destroyed ? '  Sprite destroyed.' : `  Sprite kept: ${result.sprite}`);
  return lines;
}

/** The main checkout: the parent of the Git common directory, so a worktree's run survives it. */
function mainCheckout(runner: Runner): string {
  const result = runner(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  return join(result.stdout.trim(), '..');
}

function gitValue(runner: Runner, command: string[], description: string): string {
  const result = runner(['git', ...command]);
  const value = result.stdout.trim();
  if (result.code !== 0 || value === '')
    throw new Error(`could not read ${description}: ${result.stderr.trim()}`);
  return value;
}

/** Destroy the runner Sprites a killed session left behind; never touches any other Sprite. */
function sweepLeakedSprites(runner: Runner, progress: (line: string) => void): void {
  const listing = runner(['sprite', 'api', '/v1/sprites']);
  if (listing.code !== 0) return;
  for (const name of leakedSprites(listing.stdout, Date.now())) {
    const destroyed = runner(['sprite', 'destroy', name, '--force']).code === 0;
    progress(`sprite-lane: ${destroyed ? 'destroyed' : 'could not destroy'} leaked Sprite ${name}`);
  }
}

/** The last `count` lines of `path`, or nothing when it cannot be read. */
function tail(path: string, count: number): string {
  try {
    return readFileSync(path, 'utf8').split('\n').slice(-count).join('\n');
  } catch {
    return '';
  }
}

function runOnSprite(runner: Runner, options: SpriteLaneOptions, commit: string): number {
  // The pinned Bun and the lane script come from the commit the Sprite runs, not this checkout.
  const manifest = JSON.parse(
    gitValue(runner, ['show', `${commit}:package.json`], `package.json at ${commit}`),
  ) as { packageManager?: string; scripts?: Record<string, string> };
  const bunVersion = /^bun@(.+)$/.exec(manifest.packageManager ?? '')?.[1];
  // A routed `test:slow` is a wrapper; the lane command is its local script.
  const rootScript = manifest.scripts?.['test:slow:local'] ?? manifest.scripts?.['test:slow'];
  if (bunVersion === undefined || rootScript === undefined) {
    process.stderr.write(
      `sprite-lane: package.json at ${commit} names no pinned Bun or no test:slow script\n`,
    );
    return 1;
  }
  const environment = rootScriptEnvironment();
  const token = environment['TURBO_TOKEN'];
  const team = environment['TURBO_TEAM'];
  const sprite = spriteName(commit, randomBytes(3).toString('hex'), options, Date.now());
  const scratch = join(tmpdir(), sprite);
  mkdirSync(scratch, { recursive: true });
  const progress = (line: string): void => void process.stderr.write(`${line}\n`);
  sweepLeakedSprites(runner, progress);
  if (token === undefined || token === '' || team === undefined || team === '') {
    progress('sprite-lane: TURBO_TOKEN or TURBO_TEAM is unset; running without the remote cache');
  }
  progress(`sprite-lane: running ${options.stage} on a Sprite`);
  const result = runSpriteLane(
    {
      runner,
      repository: gitValue(runner, ['remote', 'get-url', 'origin'], 'the origin URL'),
      commit,
      bunVersion,
      rootScript,
      outputDirectory: join(mainCheckout(runner), 'tmp', 'sprite-lane', sprite),
      cache: token && team ? { token, team } : undefined,
      spriteName: sprite,
      writeTemporary: (name, contents) => {
        const path = join(scratch, name);
        writeFileSync(path, contents, { mode: 0o755 });
        return path;
      },
      progress,
    },
    options,
  );
  process.stdout.write(
    options.json ? `${JSON.stringify(result)}\n` : `${summarizeSpriteLane(result).join('\n')}\n`,
  );
  for (const run of result.runs) {
    if (run.mainExit === 0 && run.separateExit === 0) continue;
    progress(
      `\nsprite-lane: the end of ${run.label}'s log:\n${tail(join(run.directory, 'log'), 60)}`,
    );
  }
  return result.code;
}

/**
 * `--route <stage> -- <local command>`: what a routed `package.json` script runs. It runs the
 * local command where `decideRoute` says so, and otherwise the stage on a Sprite at `HEAD`.
 */
function route(argv: string[]): number {
  const separator = argv.indexOf('--');
  const local = separator === -1 ? [] : argv.slice(separator + 1);
  let stage: Stage;
  try {
    stage = parseStage(argv[1]);
    if (separator !== 2 || local.length === 0) {
      throw new UsageError('usage: --route <stage> -- <local command>');
    }
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`sprite-lane: ${error.message}\n`);
    return 2;
  }
  const environment = rootScriptEnvironment();
  const runLocally = (): number =>
    Bun.spawnSync(local, { stdio: ['inherit', 'inherit', 'inherit'] }).exitCode ?? 1;
  if (
    decideRoute({ environment, spriteAvailable: true, status: '', head: '', pushed: true }).kind ===
    'local'
  ) {
    return runLocally();
  }
  const runner = defaultRunner;
  const head = gitValue(runner, ['rev-parse', 'HEAD'], 'HEAD');
  const decision = decideRoute({
    environment,
    spriteAvailable: runner(['sprite', 'org', 'list']).code === 0,
    status: runner(['git', 'status', '--porcelain']).stdout,
    head,
    pushed: runner(['git', 'branch', '--remotes', '--contains', head]).stdout.trim() !== '',
  });
  if (decision.kind === 'local') return runLocally();
  if (decision.kind === 'refuse') {
    process.stderr.write(`sprite-lane: not running ${stage}: ${decision.reason}\n`);
    return 1;
  }
  // `bun run <stage>` appends its arguments after the local script; they go to the Sprite's run.
  const localScript = ['bun', 'run', `${stage}:local`];
  const stageArguments = localScript.every((word, index) => local[index] === word)
    ? local.slice(localScript.length)
    : [];
  return runOnSprite(
    runner,
    {
      stage,
      stageArguments,
      commit: decision.commit,
      concurrency: undefined,
      repeat: 1,
      force: false,
      keep: false,
      json: false,
    },
    decision.commit,
  );
}

/** The Pueue group background lane runs wait in, with no limit on parallel tasks. */
export const BACKGROUND_GROUP = 'corvidae-sprite';

/**
 * The command a `--background` run queues: the same arguments without `--background`, pinned to
 * the commit resolved when it was queued, so a later fetch cannot change what it tests.
 */
export function backgroundCommand(argv: readonly string[], commit: string): string {
  const separator = argv.indexOf('--');
  const options = (separator === -1 ? argv : argv.slice(0, separator)).filter(
    (argument) => argument !== '--background',
  );
  const withoutCommit: string[] = [];
  for (let index = 0; index < options.length; index += 1) {
    if (options[index] === '--commit') index += 1;
    else withoutCommit.push(options[index] ?? '');
  }
  const rest = separator === -1 ? [] : argv.slice(separator);
  return ['bun', 'scripts/sprite-lane.ts', '--commit', commit, ...withoutCommit, ...rest]
    .map(shellQuote)
    .join(' ');
}

/** `--background`: queue the run as a Pueue task in this checkout and print how to follow it. */
function queueInBackground(runner: Runner, argv: string[], commit: string): number {
  const checkout = gitValue(runner, ['rev-parse', '--show-toplevel'], 'the checkout');
  const pueue = new Pueue(runner);
  try {
    pueue.ensureGroup(BACKGROUND_GROUP);
    const id = pueue.addTask({
      group: BACKGROUND_GROUP,
      label: taskLabel('sprite', checkout),
      workingDirectory: checkout,
      command: backgroundCommand(argv, commit),
      environment: rootScriptEnvironment(),
    });
    process.stdout.write(
      `sprite-lane: queued as Pueue task ${id} at ${commit.slice(0, 12)}. Follow it with pueue follow ${id}; read its result with bun scripts/worktree/pueue.ts result ${id}.\n`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof PueueUnavailable)) throw error;
    process.stderr.write(`sprite-lane: could not queue the run: ${error.message}\n`);
    return 1;
  }
}

function main(argv: string[]): number {
  if (argv[0] === '--route') return route(argv);
  const separator = argv.indexOf('--');
  const before = separator === -1 ? argv : argv.slice(0, separator);
  const after = separator === -1 ? [] : argv.slice(separator);
  const background = before.includes('--background');
  const laneArguments = background
    ? [...before.filter((argument) => argument !== '--background'), ...after]
    : argv;
  let options: SpriteLaneOptions;
  try {
    options = parseSpriteLaneOptions(laneArguments);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`sprite-lane: ${error.message}\n`);
    return 2;
  }
  const runner = defaultRunner;
  const commit =
    options.commit === undefined
      ? gitValue(runner, ['rev-parse', 'origin/main'], 'origin/main')
      : gitValue(runner, ['rev-parse', '--verify', `${options.commit}^{commit}`], options.commit);
  if (background) return queueInBackground(runner, laneArguments, commit);
  return runOnSprite(runner, options, commit);
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
