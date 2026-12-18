import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner, RunnerOptions, RunnerResult } from './chef/process-runner.ts';
import {
  backgroundCommand,
  decideRoute,
  DROP_CAPABILITIES,
  launchCommand,
  leakedSprites,
  mainLaneCommand,
  marker,
  parityProblems,
  parseCacheSummary,
  parseDone,
  parseSpriteLaneOptions,
  parseVersions,
  ROUTED_STAGES,
  RUNNER_PARITY,
  runScript,
  runSpriteLane,
  separateLaneCommand,
  setupScript,
  SPRITE_TASK_FUNCTION,
  spriteName,
  stageCommands,
  summarizeSpriteLane,
  waitCommand,
  type SpriteLaneContext,
  type SpriteLaneOptions,
} from './sprite-lane.ts';

describe('backgroundCommand', () => {
  it('pins the resolved commit, drops --background, and keeps stage arguments as given', () => {
    expect(
      backgroundCommand(
        ['--stage', 'validate', '--background', '--commit', 'abc1234', '--', '--background', 'x y'],
        'f'.repeat(40),
      ),
    ).toBe(
      `'bun' 'scripts/sprite-lane.ts' '--commit' '${'f'.repeat(40)}' '--stage' 'validate' '--' '--background' 'x y'`,
    );
  });
});

const repositoryRoot = join(import.meta.dir, '..');
const rootScripts = (
  JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  }
).scripts;
const rootScript = rootScripts['test:slow:local'] as string;

const matching = {
  os: RUNNER_PARITY.os,
  postgres: '18.7',
  node: '24.22.1',
  bun: '1.4.4',
  capabilities: '0000000000000000',
  tasks: '200',
};
const versionsLine = `SPRITE_LANE versions os=${matching.os} postgres=${matching.postgres} node=${matching.node} bun=${matching.bun} capabilities=${matching.capabilities} tasks=${matching.tasks}`;

const defaults: SpriteLaneOptions = {
  stage: 'test:slow',
  stageArguments: [],
  commit: undefined,
  concurrency: undefined,
  repeat: 1,
  force: false,
  keep: false,
  json: false,
};

describe('sprite lane options', () => {
  it('defaults to one run sized to the Sprite’s memory that uses the cache and destroys the Sprite', () => {
    expect(parseSpriteLaneOptions([])).toEqual(defaults);
  });

  it('reads every option', () => {
    expect(
      parseSpriteLaneOptions([
        '--commit',
        'abcdef1',
        '--concurrency',
        '6',
        '--repeat',
        '3',
        '--force',
        '--keep',
        '--json',
        '--stage',
        'validate',
        '--',
        '--keep',
      ]),
    ).toEqual({
      stage: 'validate',
      stageArguments: ['--keep'],
      commit: 'abcdef1',
      concurrency: 6,
      repeat: 3,
      force: true,
      keep: true,
      json: true,
    });
  });

  it('refuses a malformed commit, a zero count, a stray argument and an unknown stage', () => {
    expect(() => parseSpriteLaneOptions(['--commit', 'main'])).toThrow('commit SHA');
    expect(() => parseSpriteLaneOptions(['--repeat', '0'])).toThrow('positive integer');
    expect(() => parseSpriteLaneOptions(['extra'])).toThrow('Unexpected argument');
    expect(() => parseSpriteLaneOptions(['--stage', 'test:browser:chromium'])).toThrow(
      '--stage must be one of',
    );
  });
});

describe('sprite lane routing', () => {
  const ready = { spriteAvailable: true, status: '', head: 'abcdef1234567890', pushed: true };

  it('runs locally on CI, on the Sprite itself, and when asked', () => {
    expect(decideRoute({ ...ready, environment: { CI: 'true' } })).toEqual({ kind: 'local' });
    expect(decideRoute({ ...ready, environment: { CORVIDAE_RUN_LOCALLY: '1' } })).toEqual({
      kind: 'local',
    });
  });

  it('runs a clean, pushed HEAD on a Sprite', () => {
    expect(decideRoute({ ...ready, environment: {} })).toEqual({
      kind: 'sprite',
      commit: 'abcdef1234567890',
    });
  });

  it('refuses rather than test code the Sprite would not see', () => {
    const dirty = decideRoute({ ...ready, environment: {}, status: ' M scripts/a.ts\n' });
    expect(dirty).toMatchObject({ kind: 'refuse' });
    expect(dirty.kind === 'refuse' && dirty.reason).toContain('commit and push');
    const unpushed = decideRoute({ ...ready, environment: {}, pushed: false });
    expect(unpushed.kind === 'refuse' && unpushed.reason).toContain('is not on origin');
    const signedOut = decideRoute({ ...ready, environment: {}, spriteAvailable: false });
    expect(signedOut.kind === 'refuse' && signedOut.reason).toContain('CORVIDAE_RUN_LOCALLY=1');
  });

  it('routes each heavy root script through the runner to its local script', () => {
    for (const stage of ROUTED_STAGES) {
      expect(rootScripts[stage]).toBe(
        `bun scripts/sprite-lane.ts --route ${stage} -- bun run ${stage}:local`,
      );
      expect(rootScripts[`${stage}:local`]).toBeString();
      expect(rootScripts[`${stage}:local`]).not.toContain('sprite-lane.ts');
    }
  });

  it('runs every other stage as its root script, which runs locally on the Sprite', () => {
    expect(stageCommands({ ...defaults, stage: 'validate' }, rootScript)).toEqual({
      main: `'bun' 'run' 'validate'`,
      separate: 'true',
    });
    expect(
      stageCommands({ ...defaults, stageArguments: ['--filter=@lostgradient/weft'] }, rootScript)
        .main,
    ).toBe(`'bun' 'run' 'test:slow' '--filter=@lostgradient/weft'`);
    expect(stageCommands(defaults, rootScript).main).toStartWith(
      'turbo run test:slow test:self:slow --concurrency=$LANE_CONCURRENCY',
    );
    // The run script sets that count from the Sprite's memory: 2 below 15 GiB, 4 at or above it.
    const run = runScript('true', 'true');
    expect(run).toContain('export LANE_CONCURRENCY=$(awk');
    expect(run).toContain('print (gib >= 15 ? 4 : 2)');
    expect(stageCommands({ ...defaults, concurrency: 6 }, rootScript).main).toContain(
      '--concurrency=6',
    );
  });

  it('names each Sprite with the time no live run can still need it, and a kept one with none', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const one = spriteName('abc1234def0', 'a1b2c3', { repeat: 1, keep: false }, now);
    const five = spriteName('abc1234def0', 'a1b2c3', { repeat: 5, keep: false }, now);
    const expiry = (name: string): number =>
      Number.parseInt(/-x([0-9a-z]+)$/.exec(name)?.[1] ?? '', 36) * 1000;
    expect(one).toStartWith('corvidae-lane-abc1234def-a1b2c3-x');
    // Each run may wait up to four hours, so four more runs keep the Sprite sixteen hours longer.
    expect(Math.abs(expiry(five) - expiry(one) - 16 * 3_600_000)).toBeLessThan(2000);
    expect(expiry(one)).toBeGreaterThan(now + 4 * 3_600_000);
    expect(spriteName('abc1234def0', 'a1b2c3', { repeat: 1, keep: true }, now)).toBe(
      'corvidae-lane-abc1234def-a1b2c3-keep',
    );
  });

  it('sweeps only runner Sprites whose expiry has passed, never a live, kept or foreign one', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const expired = spriteName('abc', '1', { repeat: 1, keep: false }, now - 6 * 3_600_000);
    // A long --repeat run created ten hours ago is still within its expiry.
    const long = spriteName('abc', '2', { repeat: 5, keep: false }, now - 10 * 3_600_000);
    const kept = spriteName('abc', '3', { repeat: 1, keep: true }, now - 100 * 3_600_000);
    const listing = JSON.stringify({
      data: [
        { name: expired },
        { name: long },
        { name: kept },
        { name: 'corvidae-lane-legacy-123456' },
        { name: 'yes-chef-pilot-a' },
      ],
    });
    expect(leakedSprites(listing, now)).toEqual([expired]);
    expect(leakedSprites('not json', now)).toEqual([]);
  });

  it('forces every task of a forwarded or other stage when --force is given', () => {
    expect(
      stageCommands(
        { ...defaults, force: true, stageArguments: ['--filter=@lostgradient/weft'] },
        rootScript,
      ).main,
    ).toBe(`TURBO_FORCE=true 'bun' 'run' 'test:slow' '--filter=@lostgradient/weft'`);
    expect(stageCommands({ ...defaults, force: true, stage: 'validate' }, rootScript).main).toBe(
      `TURBO_FORCE=true 'bun' 'run' 'validate'`,
    );
    expect(stageCommands({ ...defaults, force: true }, rootScript).main).toEndWith(' --force');
  });
});

describe('sprite lane commands', () => {
  it('runs the root test:slow script at the chosen concurrency without Ventriloquist', () => {
    const command = mainLaneCommand(rootScript, 4, false);
    expect(command).toContain('--concurrency=4');
    expect(command).not.toContain('--concurrency=1');
    expect(command).toEndWith(`--continue '--filter=!@lostgradient/ventriloquist'`);
  });

  it('adds --force to both commands when asked', () => {
    expect(mainLaneCommand(rootScript, 2, true)).toEndWith(' --force');
    expect(separateLaneCommand(true)).toBe(
      `turbo run test:slow --concurrency=1 '--filter=@lostgradient/ventriloquist' --force`,
    );
  });

  it('refuses a root script that no longer names --concurrency=1 exactly once', () => {
    expect(() => mainLaneCommand('turbo run test:slow', 4, false)).toThrow('exactly once');
    expect(() =>
      mainLaneCommand('turbo --concurrency=1 run test:slow --concurrency=1', 4, false),
    ).toThrow('found 2');
  });

  it('runs across the shards of main.yml tests-slow what one Sprite lane runs, each workspace once', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/main.yml'), 'utf8');
    const job = workflow.split('\n  tests-slow:\n')[1]?.split('\n  browser:\n')[0] ?? '';
    const unquoted = (command: string) => command.replaceAll("'", '');
    // The matrix is two JSON lists in one expression: every shard, then the shards of a run
    // without `heavy_suites`.
    const [heavy, light] = [...job.matchAll(/'(\[\{.+?\}\])'/gu)].map(
      (match) => JSON.parse(match[1] as string) as { name: string; tasks: string }[],
    );
    expect(light?.map((shard) => shard.name)).toEqual(['root']);
    expect(heavy?.find((shard) => shard.name === 'root')).toEqual(light?.[0] as never);

    const lane = unquoted(mainLaneCommand(rootScript, 1, false));
    const filters = (command: string, prefix: string) =>
      command
        .split(' ')
        .filter((word) => word.startsWith(prefix))
        .map((word) => word.slice(prefix.length))
        .toSorted();
    const tasks = (command: string) =>
      command.split(' ').filter((word) => /^test(:[a-z]+)+$/u.test(word));
    const rest = ` ${heavy?.find((shard) => shard.name === 'rest')?.tasks ?? ''} `;
    const named = (heavy ?? []).flatMap((shard) => filters(shard.tasks, '--filter=@'));
    // Every task of the lane runs in some shard, a workspace with a shard of its own is left out of
    // `rest`, and `rest` leaves out nothing else but what the lane itself leaves out.
    expect([...new Set((heavy ?? []).flatMap((shard) => tasks(shard.tasks)))].toSorted()).toEqual(
      tasks(lane).toSorted(),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(named).size).toBe(named.length);
    expect(filters(rest, '--filter=!@')).toEqual(
      [...named, ...filters(lane, '--filter=!@')].toSorted(),
    );
    expect(rest).toContain(' --continue ');

    const separate = /- run: bunx (turbo run test:slow .+)$/mu.exec(job)?.[1] ?? '';
    expect(unquoted(separateLaneCommand(false))).toBe(separate);
  });

  it('pins Bun, checks out the commit and reports the versions parity is judged on', () => {
    const script = setupScript('https://example.test/corvidae.git', 'abc1234', '1.4.4');
    expect(script).toContain(`git checkout --quiet 'abc1234'`);
    expect(script).toContain(`bash -s 'bun-v1.4.4'`);
    expect(script).toContain('apt-get install -y -qq postgresql lsof');
    expect(script).toContain('export CI=true');
    expect(script).toContain('SPRITE_LANE versions os=$VERSION_ID');
  });

  it('writes the done file last, after the log is closed', () => {
    const script = runScript(`'bun' 'run' 'validate'`, 'true');
    expect(script.indexOf('> "$directory/log"')).toBeLessThan(script.indexOf('/done"'));
    expect(script).toContain(`\n'bun' 'run' 'validate'\nmain_exit=$?`);
  });

  it('exports no variable a turbo.json task hashes except CI, so cache keys match CI', () => {
    const configuration = readFileSync(join(repositoryRoot, 'turbo.json'), 'utf8');
    const hashed = new Set(
      [...configuration.matchAll(/"env":\s*\[([^\]]*)\]/g)].flatMap((match) =>
        [...(match[1] ?? '').matchAll(/"([A-Z0-9_]+)"/g)].map((name) => name[1] ?? ''),
      ),
    );
    expect(hashed.has('CORVIDAE_NODE_BINARY')).toBe(true);
    const exported = [
      ...setupScript('https://example.test/corvidae.git', 'abc1234', '1.4.4').matchAll(
        /^export ([A-Z0-9_]+)=/gm,
      ),
    ].map((match) => match[1] ?? '');
    expect(exported.filter((name) => hashed.has(name))).toEqual(['CI']);
  });

  it('waits a bounded number of rounds for the done file, then reports pending', () => {
    const command = waitCommand('run-2');
    expect(command).toContain('[ -f $HOME/lane/runs/run-2/done ]');
    expect(command).toContain('seq 1 40');
    expect(command).toEndWith('echo SPRITE_LANE pending');
  });

  it('reports a run whose recorded process is gone without a result as died', () => {
    const command = waitCommand('run-2');
    expect(command).toContain(
      '[ -f $HOME/lane/runs/run-2/pid ] && ! kill -0 "$(cat $HOME/lane/runs/run-2/pid)"',
    );
    // A done file written just before the process exits still wins over died.
    expect(command.indexOf('echo SPRITE_LANE died')).toBeGreaterThan(
      command.lastIndexOf('SPRITE_LANE done'),
    );
    expect(runScript('true', 'true')).toContain('echo $$ > "$directory/pid"');
  });

  it('launches detached and reads the credentials from standard input, never its arguments', () => {
    const command = launchCommand('run-1');
    expect(command).toContain('IFS= read -r TURBO_TOKEN');
    expect(command).toContain('setsid nohup');
    expect(command).toEndWith('echo SPRITE_LANE launched');
  });

  it('never follows the background & with a separator, which bash rejects', () => {
    expect(launchCommand('run-1')).not.toMatch(/&\s*;/);
    expect(
      launchCommand('run-1')
        .split('\n')
        .find((line) => line.includes('setsid')),
    ).toEndWith('&');
  });
});

describe('sprite lane parsing', () => {
  it('reads a marker line and the versions on it', () => {
    expect(parseVersions(marker(`noise\n${versionsLine}\n`, 'versions') ?? '')).toEqual(matching);
    expect(marker('nothing here', 'versions')).toBeUndefined();
    expect(() => parseVersions('os=26.04 postgres=18.7')).toThrow('no node version');
  });

  it('matches the runner, and names each difference', () => {
    expect(parityProblems(matching, '1.4.4')).toEqual([]);
    expect(
      parityProblems(
        {
          os: '24.04',
          postgres: '16.4',
          node: '22.1.0',
          bun: '1.4.3',
          capabilities: '00000000a82435fb',
          tasks: '000',
        },
        '1.4.4',
      ),
    ).toEqual([
      `Ubuntu 24.04, but the runner is Ubuntu ${RUNNER_PARITY.os}`,
      `PostgreSQL 16.4, but the runner has PostgreSQL ${RUNNER_PARITY.postgresMajor}`,
      `Node.js 22.1.0, but the runner has Node.js ${RUNNER_PARITY.nodeMajor}`,
      'Bun 1.4.3, but package.json pins 1.4.4',
      "a stage would run with Linux capabilities 00000000a82435fb, but the runner's user has none",
      "the Sprite's Tasks API answered 000, so nothing would keep a detached run from being paused and killed",
    ]);
  });

  it('runs the stage, and measures the capabilities, with every capability dropped', () => {
    const run = runScript(`'bun' 'run' 'validate'`, 'true');
    expect(run).toContain(`${DROP_CAPABILITIES} bash -s > "$directory/log" 2>&1 <<'STAGE'`);
    expect(run.indexOf("<<'STAGE'")).toBeLessThan(run.indexOf(`'bun' 'run' 'validate'`));
    expect(run.indexOf(`'bun' 'run' 'validate'`)).toBeLessThan(run.indexOf('\nSTAGE\n'));
    expect(setupScript('https://example.test/corvidae.git', 'abc1234', '1.4.4')).toContain(
      `capabilities=$(${DROP_CAPABILITIES} awk '/^CapEff/ {print $2}' /proc/self/status)`,
    );
  });

  it('holds the Sprite awake with a renewed Tasks API hold for as long as the run lasts', () => {
    const run = runScript('true', 'true');
    expect(run).toContain(SPRITE_TASK_FUNCTION);
    expect(run).toContain(
      'sprite_task -X POST http://sprite/v1/tasks -d "{\\"name\\":\\"$task\\",\\"expire\\":\\"5m\\"}"',
    );
    expect(run).toContain(`while sleep 60; do sprite_task -X PUT "http://sprite/v1/tasks/$task"`);
    expect(run).toContain(`trap 'kill "$heartbeat" 2>/dev/null; sprite_task -X DELETE`);
    // The hold is taken before the stage starts.
    expect(run.indexOf('-X POST http://sprite/v1/tasks')).toBeLessThan(run.indexOf("<<'STAGE'"));
  });

  it('records a stage that died before its result as a failure', () => {
    const run = runScript('true', 'true');
    expect(run).toContain('[ -f "$directory/fields" ] || echo "125 125 0 0" > "$directory/fields"');
    expect(run.trimEnd().split('\n').at(-1)).toBe('mv "$directory/fields" "$directory/done"');
  });

  it('reads a run result and refuses a torn one', () => {
    expect(parseDone('0 1 1679 34')).toEqual([0, 1, 1679, 34]);
    expect(() => parseDone('0 1')).toThrow('unreadable');
  });

  it('takes the largest Turborepo summary, colored or not', () => {
    const log = [
      '//:test:self:slow: Cached:    0 cached, 8 total',
      '\u001b[1mCached:    50 cached, 51 total\u001b[0m',
      'Cached:    1 cached, 1 total',
    ].join('\n');
    expect(parseCacheSummary(log)).toEqual({ cached: 50, total: 51 });
    expect(parseCacheSummary('no summary')).toBeUndefined();
  });
});

interface Call {
  command: string[];
  options: RunnerOptions | undefined;
}

/** A fake `sprite` command line: answers each call from `answer`, and records every call. */
function fakeSprite(
  answer: (command: string[], options?: RunnerOptions) => Partial<RunnerResult>,
): {
  runner: Runner;
  calls: Call[];
} {
  const calls: Call[] = [];
  const runner: Runner = (command, options) => {
    calls.push({ command, options });
    return { code: 0, stdout: '', stderr: '', ...answer(command, options) };
  };
  return { runner, calls };
}

/** The `bash -c` script of a `sprite exec` call, or the empty string for any other call. */
function script(command: string[]): string {
  return command[0] === 'sprite' && command[1] === 'exec' ? (command.at(-1) ?? '') : '';
}

/** A log that does not compress into one chunk: each line carries a distinct digest. */
const healthyLog = `${Array.from(
  { length: 4_000 },
  (_, index) => `(pass) test ${createHash('sha256').update(String(index)).digest('hex')}\n`,
).join('')}Cached:    50 cached, 51 total\n`;

/**
 * Serve `contents` the way the Sprite does for `fetchFile`: the encode step reports the encoded
 * length and the digest, and each chunk call returns that slice, failing the first time at
 * `failFirstAt` (an offset) to stand in for a dropped connection.
 */
function serveFile(
  contents: string,
  options: { failFirstAt?: number; digest?: string } = {},
): (body: string) => Partial<RunnerResult> | undefined {
  const encoded = Buffer.from(Bun.gzipSync(Buffer.from(contents))).toString('base64');
  const digest = options.digest ?? createHash('sha256').update(contents).digest('hex');
  let failed = false;
  return (body) => {
    if (body.startsWith('gzip -c'))
      return { stdout: `SPRITE_LANE encoded ${encoded.length} ${digest}\n` };
    const chunk = /^tail -c \+(\d+) \S+ \| head -c (\d+)$/.exec(body);
    if (chunk === null) return undefined;
    const offset = Number(chunk[1]) - 1;
    if (offset === options.failFirstAt && !failed) {
      failed = true;
      return { code: 1, stderr: 'Error: connection closed' };
    }
    return { stdout: encoded.slice(offset, offset + Number(chunk[2])) };
  };
}

function healthySprite(
  done = '0 0 120 30',
  file = serveFile(healthyLog),
): (command: string[], options?: RunnerOptions) => Partial<RunnerResult> {
  return (command) => {
    const body = script(command);
    if (body.includes('/setup.sh')) return { stdout: `${versionsLine}\n` };
    if (body.includes('setsid nohup')) return { stdout: 'SPRITE_LANE launched\n' };
    if (body.includes('seq 1')) return { stdout: `SPRITE_LANE done ${done}\n` };
    return file(body) ?? {};
  };
}

function context(runner: Runner, cache?: { token: string; team: string }): SpriteLaneContext {
  const directory = mkdtempSync(join(tmpdir(), 'sprite-lane-'));
  return {
    runner,
    repository: 'https://example.test/corvidae.git',
    commit: 'abc1234def',
    bunVersion: '1.4.4',
    rootScript,
    outputDirectory: join(directory, 'output'),
    cache,
    spriteName: 'corvidae-lane-test',
    writeTemporary: (name) => join(directory, name),
    progress: () => {},
  };
}

describe('runSpriteLane', () => {
  it('prepares, runs, collects and destroys the Sprite', () => {
    const { runner, calls } = fakeSprite(healthySprite());
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(0);
    expect(result.versions).toEqual(matching);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({ label: 'run-1', mainExit: 0, cached: 50, total: 51 });
    expect(calls[0]?.command).toEqual(['sprite', 'create', 'corvidae-lane-test']);
    expect(calls.at(-1)?.command).toEqual(['sprite', 'destroy', 'corvidae-lane-test', '--force']);
    expect(result.destroyed).toBe(true);
    expect(readFileSync(join(result.runs[0]?.directory ?? '', 'log'), 'utf8')).toBe(healthyLog);
  });

  it('copies a log larger than one chunk in pieces, retrying a dropped chunk', () => {
    const { runner, calls } = fakeSprite(
      healthySprite('0 0 120 30', serveFile(healthyLog, { failFirstAt: 48 * 1024 })),
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(0);
    const chunks = calls.filter((call) => script(call.command).startsWith('tail -c'));
    expect(chunks.length).toBeGreaterThan(1);
    expect(
      chunks.every((call) => Number(/head -c (\d+)/.exec(script(call.command))?.[1]) <= 48 * 1024),
    ).toBe(true);
    expect(readFileSync(join(result.runs[0]?.directory ?? '', 'log'), 'utf8')).toBe(healthyLog);
  });

  it('refuses a log whose digest does not match what the Sprite sent', () => {
    const { runner } = fakeSprite(
      healthySprite('0 0 120 30', serveFile(healthyLog, { digest: '0'.repeat(64) })),
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(1);
    expect(result.problems[0]).toContain('changed in transfer');
    expect(result.destroyed).toBe(true);
  });

  it('sends the cache token on standard input and never in a command', () => {
    const token = 'turbo-token-sentinel';
    const { runner, calls } = fakeSprite(healthySprite());
    runSpriteLane(context(runner, { token, team: 'team' }), defaults);
    const launch = calls.find((call) => script(call.command).includes('setsid nohup'));
    expect(launch?.options?.input).toBe(`${token}\nteam\n`);
    for (const call of calls) expect(call.command.join(' ')).not.toContain(token);
  });

  it('sends empty credentials without a cache, so the run unsets them', () => {
    const { runner, calls } = fakeSprite(healthySprite());
    runSpriteLane(context(runner), defaults);
    const launch = calls.find((call) => script(call.command).includes('setsid nohup'));
    expect(launch?.options?.input).toBe('\n\n');
  });

  it('runs --repeat times on the same Sprite and fails when one run fails', () => {
    const { runner, calls } = fakeSprite(healthySprite('1 0 120 30'));
    const result = runSpriteLane(context(runner), { ...defaults, repeat: 3 });
    expect(result.runs.map((run) => run.label)).toEqual(['run-1', 'run-2', 'run-3']);
    expect(calls.filter((call) => call.command[1] === 'create')).toHaveLength(1);
    expect(result.code).toBe(1);
  });

  it('refuses to run on a Sprite that drifted from the runner, and still destroys it', () => {
    const { runner, calls } = fakeSprite((command) =>
      script(command).includes('/setup.sh')
        ? {
            stdout:
              'SPRITE_LANE versions os=24.04 postgres=18.7 node=24.1.0 bun=1.4.4 capabilities=0000000000000000 tasks=200\n',
          }
        : {},
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(1);
    expect(result.problems).toEqual([`Ubuntu 24.04, but the runner is Ubuntu ${RUNNER_PARITY.os}`]);
    expect(calls.some((call) => script(call.command).includes('setsid nohup'))).toBe(false);
    expect(result.destroyed).toBe(true);
  });

  it('reports a failed setup with its output, and destroys the Sprite', () => {
    const { runner } = fakeSprite((command) =>
      script(command).includes('/setup.sh')
        ? { code: 1, stdout: 'E: Unable to locate package\nSPRITE_LANE setup-failed 100\n' }
        : {},
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(1);
    expect(result.problems[0]).toContain('Unable to locate package');
    expect(result.destroyed).toBe(true);
  });

  it('keeps waiting through pending rounds and a dropped connection', () => {
    let waits = 0;
    const healthy = healthySprite();
    const { runner } = fakeSprite((command, options) => {
      if (!script(command).includes('seq 1')) return healthy(command, options);
      waits += 1;
      if (waits === 1) return { stdout: 'SPRITE_LANE pending\n' };
      if (waits === 2) return { code: 1, stderr: 'websocket closed' };
      return { stdout: 'SPRITE_LANE done 0 0 10 5\n' };
    });
    const result = runSpriteLane(context(runner), defaults);
    expect(waits).toBe(3);
    expect(result.code).toBe(0);
  });

  it('fails a run that died on the Sprite at once, and still destroys it', () => {
    const healthy = healthySprite();
    const { runner } = fakeSprite((command, options) =>
      script(command).includes('seq 1')
        ? { stdout: 'SPRITE_LANE died\n' }
        : healthy(command, options),
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(1);
    expect(result.problems[0]).toContain('run-1 died');
    expect(result.destroyed).toBe(true);
  });

  it('copies a dead run’s partial log off before the Sprite is destroyed', () => {
    const healthy = healthySprite();
    const { runner } = fakeSprite((command, options) =>
      script(command).includes('seq 1')
        ? { stdout: 'SPRITE_LANE died\n' }
        : healthy(command, options),
    );
    const runContext = context(runner);
    runSpriteLane(runContext, defaults);
    expect(readFileSync(join(runContext.outputDirectory, 'run-1', 'log'), 'utf8')).toBe(healthyLog);
  });

  it('gives up after repeated lost connections instead of waiting for ever', () => {
    const healthy = healthySprite();
    const { runner } = fakeSprite((command, options) =>
      script(command).includes('seq 1')
        ? { code: 255, stderr: 'connection refused' }
        : healthy(command, options),
    );
    const result = runSpriteLane(context(runner), defaults);
    expect(result.code).toBe(1);
    expect(result.problems[0]).toContain('lost the Sprite while waiting for run-1');
    expect(result.destroyed).toBe(true);
  });

  it('summarizes the versions, each run, every problem and what happened to the Sprite', () => {
    const { runner } = fakeSprite(healthySprite());
    const lines = summarizeSpriteLane(runSpriteLane(context(runner), defaults));
    expect(lines[0]).toBe('sprite-lane: corvidae-lane-test at abc1234def');
    expect(lines[1]).toBe('  Ubuntu 26.04, PostgreSQL 18.7, Node.js 24.22.1, Bun 1.4.4');
    expect(lines[2]).toStartWith(
      '  run-1: lane exit 0 (120s), @lostgradient/ventriloquist exit 0 (30s), 50/51 cached: ',
    );
    expect(lines.at(-1)).toBe('  Sprite destroyed.');
  });

  it('keeps the Sprite with --keep', () => {
    const { runner, calls } = fakeSprite(healthySprite());
    const result = runSpriteLane(context(runner), { ...defaults, keep: true });
    expect(calls.some((call) => call.command[1] === 'destroy')).toBe(false);
    expect(result.destroyed).toBe(false);
  });
});
