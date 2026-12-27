/**
 * COR-3641: `live.json` with the clock and the process table supplied. What the recorder writes and
 * when, and what `doctor` says from a record it can and cannot believe.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { createLiveRecorder } from './live-state.ts';
import { scopeId } from './pairing-controller.test-support.ts';
import { nothingLive, picture, reportSchema, type Report } from './worker-doctor.test-support.ts';
import {
  freshDirectory,
  invoke,
  processTable,
  removeFreshDirectories,
} from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const epoch = Date.parse('2026-12-27T12:00:00.000Z');
const at = (milliseconds: number) => new Date(milliseconds).toISOString();
const holder = 4242;
const token = 'token-of-the-holder';
const running = processTable(new Map([[holder, 'then']]));
const registered = '2026-12-27T11:00:00.000Z';

/** A record `run` would write at the epoch. */
const record = {
  version: 1,
  holder: token,
  state: 'admitting',
  healthy: true,
  ready: true,
  capabilities: ['model-access'],
  lastRegistration: registered,
  writtenAt: at(epoch),
} as const;

const believed: Report['live'] = {
  ...nothingLive,
  state: 'admitting',
  healthy: true,
  ready: true,
  capabilities: ['model-access'],
  lastRegistration: registered,
};

/** Everything a record that cannot speak for a Worker still says. */
const silent: Report['live'] = { ...nothingLive, lastRegistration: registered };

async function createHome() {
  const home = join(freshDirectory('live'), 'CANARY-home');
  expect(await invoke(['init', '--home', home])).toMatchObject({ code: 0 });
  const path = join(home, 'live.json');
  const write = (value: unknown) =>
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  const hold = (startedAt = 'then', pid = holder) =>
    writeFileSync(
      join(home, 'instance.lock'),
      `${JSON.stringify({ version: 1, pid, startedAt, token })}\n`,
      { mode: 0o600 },
    );
  async function doctor(now = epoch, table = running) {
    const result = await invoke(['doctor', '--json', '--home', home], {
      guard: { processTable: table },
      pairing: { now: () => now },
    });
    const report = reportSchema.parse(JSON.parse(result.output));
    return { ...result, report };
  }
  async function live(now?: number) {
    const { report } = await doctor(now);
    return report.live;
  }
  return { home, path, write, hold, doctor, live };
}

describe('doctor with the guard held', () => {
  test.each([
    ['just written', 0],
    ['thirty seconds old', 30_000],
  ])('believes a record %s', async (_name, age) => {
    const home = await createHome();
    home.hold();
    home.write(record);
    const { report } = await home.doctor(epoch + age);
    expect(report.guard).toBe('held');
    expect(report.live).toEqual(believed);
  });

  test('does not believe a record older than thirty seconds', async () => {
    const home = await createHome();
    home.hold();
    home.write(record);
    expect(await home.live(epoch + 30_001)).toEqual(silent);
  });

  test('does not believe a record written in the future', async () => {
    const home = await createHome();
    home.hold();
    home.write(record);
    expect(await home.live(epoch - 1)).toEqual(silent);
  });

  test('does not believe the record of another holder', async () => {
    const home = await createHome();
    home.hold();
    home.write({ ...record, holder: 'token-of-an-earlier-run' });
    expect(await home.live()).toEqual(silent);
  });

  test.each([
    ['has ended', processTable(new Map())],
    ['gave its number to another', processTable(new Map([[holder, 'later']]))],
  ])('does not believe a record whose holder %s', async (_name, table) => {
    const home = await createHome();
    home.hold();
    home.write(record);
    const { report } = await home.doctor(epoch, table);
    expect(report.guard).toBe('stale');
    expect(report.live).toEqual(silent);
  });

  test('does not believe a record whose holder cannot be checked', async () => {
    const home = await createHome();
    home.hold();
    home.write(record);
    const unreadable = { isAlive: () => true, startTime: () => undefined };
    const { report } = await home.doctor(epoch, unreadable);
    expect(report.guard).toBe('unknown');
    expect(report.live).toEqual(silent);
  });

  test('says nothing of a Worker while pair holds the guard', async () => {
    const home = await createHome();
    home.write(record);
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<string>();
    const pairing = invoke(
      [
        'pair',
        '--origin',
        'http://127.0.0.1:9',
        '--scope',
        scopeId,
        '--code-stdin',
        '--yes',
        '--home',
        home.home,
      ],
      {
        input: {
          isTerminal: false,
          readTerminal: () => Promise.reject(new Error('No command should prompt.')),
          readProtected: () => {
            asked.resolve();
            return answered.promise;
          },
          end: () => undefined,
        },
      },
    );
    await waitUntil(() => readdirSync(home.home).includes('instance.lock'), {
      message: 'the guard',
    });
    await asked.promise;
    const result = await invoke(['doctor', '--json', '--home', home.home], {
      pairing: { now: () => epoch },
    });
    const report = reportSchema.parse(JSON.parse(result.output));
    expect(report.guard).toBe('held');
    expect(report.live).toEqual(silent);
    answered.reject(new Error('No code.'));
    const { code } = await pairing;
    expect(code).not.toBe(0);
  });
});

describe('doctor with the guard free', () => {
  test('reports a stopped Worker whatever the age of its record', async () => {
    const home = await createHome();
    // What it says of health and readiness is not repeated: nothing is running.
    home.write({ ...record, state: 'stopped' });
    const { report } = await home.doctor(epoch + 90 * 24 * 3_600_000);
    expect(report.guard).toBe('free');
    expect(report.live).toEqual({
      ...believed,
      state: 'stopped',
      healthy: false,
      ready: false,
    });
  });

  test.each(['connecting', 'registered', 'admitting', 'draining'] as const)(
    'says nothing from a record that was still %s',
    async (state) => {
      const home = await createHome();
      home.write({ ...record, state });
      expect(await home.live()).toEqual(silent);
    },
  );

  test('has no registration time to report when none was recorded', async () => {
    const home = await createHome();
    home.write({ ...record, state: 'stopped', lastRegistration: null });
    expect(await home.live()).toMatchObject({ lastRegistration: 'unknown' });
  });

  test('prints an empty list of capabilities as none', async () => {
    const home = await createHome();
    home.write({ ...record, state: 'stopped', capabilities: [] });
    const { output } = await invoke(['doctor', '--home', home.home]);
    expect(output).toContain('capabilities none, lastRegistration');
  });
});

/** Each way `live.json` can hold nothing this version vouches for. */
const { writtenAt: _writtenAt, ...withoutWrittenAt } = record;
const unusable: readonly [string, (path: string) => void][] = [
  ['is missing', () => undefined],
  ['is not JSON', (path) => writeFileSync(path, 'CANARY not json')],
  ['is not an object', (path) => writeFileSync(path, '["CANARY"]')],
  ['is too large', (path) => writeFileSync(path, `${JSON.stringify(record)}${' '.repeat(65_536)}`)],
  ['is newer', (path) => writeFileSync(path, JSON.stringify({ ...record, version: 2 }))],
  [
    'has a field this version does not know',
    (path) => writeFileSync(path, JSON.stringify({ ...record, note: 'CANARY' })),
  ],
  ['lacks a field', (path) => writeFileSync(path, JSON.stringify(withoutWrittenAt))],
  [
    'names a capability nobody has',
    (path) => writeFileSync(path, JSON.stringify({ ...record, capabilities: ['CANARY'] })),
  ],
  [
    'holds a time that is no instant',
    (path) => writeFileSync(path, JSON.stringify({ ...record, lastRegistration: 'CANARY' })),
  ],
  [
    'is a symbolic link',
    (path) => {
      writeFileSync(`${path}.CANARY-target`, JSON.stringify(record));
      symlinkSync(`${path}.CANARY-target`, path);
    },
  ],
  ['is a directory', (path) => mkdirSync(path)],
];

describe('doctor with a record it cannot use', () => {
  test.each(unusable)('says nothing when live.json %s', async (_name, plant) => {
    const home = await createHome();
    home.hold();
    const without = await home.doctor();
    plant(home.path);
    const before = picture(home.home);
    const { report, code, output, errors } = await home.doctor();
    expect(report.live).toEqual(nothingLive);
    expect({ code, findings: report.findings, errors }).toEqual({
      code: without.code,
      findings: without.report.findings,
      errors: '',
    });
    expect(output).not.toContain('CANARY');
    const text = await invoke(['doctor', '--home', home.home]);
    expect(text.output + text.errors).not.toContain('CANARY');
    expect(picture(home.home)).toEqual(before);
  });
});

/** A recorder over a fresh home, with the clock and the look it is given. */
function createRecorder() {
  const home = freshDirectory('recorder');
  const path = join(home, 'live.json');
  let time = epoch;
  const said: string[] = [];
  const look = createLiveRecorder({
    home,
    holder: token,
    now: () => time,
    report: { say: () => said.push('say'), changed: () => said.push('changed') },
  });
  let status = {
    state: 'connecting' as Parameters<typeof look>[0]['state'],
    healthy: true,
    ready: false,
    capabilities: [] as string[],
  };
  return {
    home,
    path,
    said,
    /** Looks at the host `after` milliseconds later, with `changes` since the last look. */
    looks(after: number, changes: Partial<typeof status> = {}) {
      time += after;
      status = { ...status, ...changes };
      look(status);
    },
    read: () => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>,
    identity: () => lstatSync(path).ino,
  };
}

describe('the recorder', () => {
  test('writes a whole record, readable by its owner alone', () => {
    const recorder = createRecorder();
    recorder.looks(0);
    expect(recorder.read()).toEqual({
      version: 1,
      holder: token,
      state: 'connecting',
      healthy: true,
      ready: false,
      capabilities: [],
      lastRegistration: null,
      writtenAt: at(epoch),
    });
    expect(lstatSync(recorder.path).mode & 0o777).toBe(0o600);
    expect(readdirSync(recorder.home)).toEqual(['live.json']);
  });

  test('replaces the record on each change, and otherwise every ten seconds', () => {
    const recorder = createRecorder();
    recorder.looks(0);
    let written = recorder.read();

    recorder.looks(9999);
    expect(recorder.read()).toEqual(written);
    recorder.looks(1);
    expect(recorder.read()).toEqual({ ...written, writtenAt: at(epoch + 10_000) });

    for (const changes of [
      { state: 'registered' },
      { healthy: false },
      { ready: true },
      { capabilities: ['cancellation'] },
    ] as const) {
      written = recorder.read();
      const identity = recorder.identity();
      recorder.looks(1, changes as Parameters<typeof recorder.looks>[1]);
      expect(recorder.read()).toMatchObject(changes);
      expect(recorder.read()['writtenAt']).not.toBe(written['writtenAt']);
      // Renamed into place, not written over.
      expect(recorder.identity()).not.toBe(identity);
    }
    expect(readdirSync(recorder.home)).toEqual(['live.json']);
  });

  test('keeps the time of a registration until the engine accepts another', () => {
    const recorder = createRecorder();
    const registration = () => recorder.read()['lastRegistration'];
    recorder.looks(0);
    recorder.looks(1000, { state: 'registered' });
    expect(registration()).toBe(at(epoch + 1000));
    recorder.looks(1000, { state: 'admitting' });
    recorder.looks(1000, { state: 'registered' });
    recorder.looks(1000, { state: 'connecting' });
    recorder.looks(60_000);
    expect(registration()).toBe(at(epoch + 1000));
    recorder.looks(1000, { state: 'admitting' });
    expect(registration()).toBe(at(epoch + 65_000));
  });

  test('writes again when the clock was set back', () => {
    const recorder = createRecorder();
    recorder.looks(0);
    recorder.looks(-3_600_000);
    expect(recorder.read()['writtenAt']).toBe(at(epoch - 3_600_000));
  });

  test('writes over what a killed process left staged', () => {
    const recorder = createRecorder();
    writeFileSync(join(recorder.home, 'live.json.tmp'), 'x'.repeat(4096), { mode: 0o644 });
    recorder.looks(0);
    expect(recorder.read()['state']).toBe('connecting');
    expect(lstatSync(recorder.path).mode & 0o777).toBe(0o600);
    expect(readdirSync(recorder.home)).toEqual(['live.json']);
  });

  test('reports a record it cannot write, and tries again at the next look', () => {
    const recorder = createRecorder();
    mkdirSync(recorder.path);
    recorder.looks(0);
    recorder.looks(250);
    expect(recorder.said).toEqual(['say', 'say']);
    expect(readdirSync(recorder.home)).toEqual(['live.json']);
    rmSync(recorder.path, { recursive: true });
    recorder.looks(250);
    expect(recorder.said).toEqual(['say', 'say', 'changed']);
    expect(recorder.read()['state']).toBe('connecting');
  });
});
