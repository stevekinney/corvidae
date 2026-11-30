import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import { ROUND_LIMIT, runRounds } from './design-rounds.ts';
import { UsageError } from './process-runner.ts';

let sandbox: string;
let stateDirectory: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'design-rounds-'));
  stateDirectory = join(sandbox, 'state');
});
afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

/** A capture directory whose summary says whether its coverage was complete, or has none. */
function capture(
  name: string,
  coverage: { complete: boolean; expected: number; missing?: unknown[] } | null,
): string {
  const directory = join(sandbox, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'summary.json'),
    JSON.stringify(coverage === null ? { captures: 3 } : { captures: 3, coverage }),
  );
  return directory;
}

const complete = { complete: true, expected: 3, missing: [] };

/** A head per capture directory, so each distinct capture below is a distinct commit. */
function headOf(directory: string): string {
  return createHash('sha1').update(directory).digest('hex');
}

/** The directory lock stands in as a plain call: the lock only matters between concurrent processes. */
const dependencies = {
  withLock: <T>(_directory: string, operation: () => T) => Promise.resolve(operation()),
};

function dispatch(branch: string, directory: string, head = headOf(directory)) {
  return runRounds(
    [
      'dispatch',
      '--branch',
      branch,
      '--capture',
      directory,
      '--head',
      head,
      '--state-directory',
      stateDirectory,
    ],
    dependencies,
  );
}

async function codeOf(branch: string, directory: string): Promise<number> {
  const result = await dispatch(branch, directory);
  return result.code;
}

describe('design-rounds dispatch', () => {
  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('allows one full round and one narrow look, then returns NEEDS_JUDGMENT on the third dispatch', async () => {
    const first = await dispatch('chef/a', capture('one', complete));
    expect(first.code).toBe(0);
    expect(first.output).toContain('full round (round 1 of 2) counted');
    const second = await dispatch('chef/a', capture('two', complete));
    expect(second.code).toBe(0);
    expect(second.output).toContain('narrow look (round 2 of 2) counted');
    const third = await dispatch('chef/a', capture('three', complete));
    expect(third.code).toBe(1);
    expect(third.output).toContain('NEEDS_JUDGMENT');
    expect(ROUND_LIMIT).toBe(2);
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('counts per branch, so another branch still has its rounds', async () => {
    await dispatch('chef/a', capture('one', complete));
    await dispatch('chef/a', capture('two', complete));
    expect(await codeOf('chef/b', capture('three', complete))).toBe(0);
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('treats a repeated capture as the same round, not a new one', async () => {
    const directory = capture('one', complete);
    expect(await codeOf('chef/a', directory)).toBe(0);
    const again = await dispatch('chef/a', directory);
    expect(again.code).toBe(0);
    expect(again.output).toContain('already counted');
    expect(await codeOf('chef/a', capture('two', complete))).toBe(0);
    expect(await codeOf('chef/a', capture('three', complete))).toBe(1);
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('keys a round on the head, so recapturing a commit elsewhere cannot spend or reset rounds', async () => {
    const head = 'abcdef0';
    const first = await dispatch('chef/a', capture('one', complete), head);
    expect(first.code).toBe(0);
    const recaptured = await dispatch('chef/a', capture('again', complete), head);
    expect(recaptured.code).toBe(0);
    expect(recaptured.output).toContain(`already counted for head ${head}`);
    expect(await codeOf('chef/a', capture('two', complete))).toBe(0);
    expect(await codeOf('chef/a', capture('three', complete))).toBe(1);
    // Recapturing the first head after the rounds are spent changes nothing.
    const fourth = await dispatch('chef/a', capture('fourth', complete), head);
    expect(fourth.output).toContain('already counted');
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('names chef/capture-1920 when every missing capture is at 1920', async () => {
    const wide = capture('wide', {
      complete: false,
      expected: 6,
      missing: [{ width: 1920 }, { width: 1920 }],
    });
    const refused = await dispatch('chef/a', wide);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('1920 captures come from chef/capture-1920 (COR-2445)');
    const mixed = capture('mixed', {
      complete: false,
      expected: 6,
      missing: [{ width: 1920 }, { width: 375 }],
    });
    const other = await dispatch('chef/a', mixed);
    expect(other.output).not.toContain('capture-1920');
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('refuses a capture that expected nothing: an empty plan proves nothing', async () => {
    const empty = capture('empty', { complete: true, expected: 0, missing: [] });
    const refused = await dispatch('chef/a', empty);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('expected no captures');
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('counts only a round whose capture manifest was complete: coverage before counting', async () => {
    const incomplete = capture('partial', { complete: false, expected: 5, missing: [{}, {}] });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const refused = await dispatch('chef/a', incomplete);
      expect(refused.code).toBe(1);
      expect(refused.output).toContain('not counted');
      expect(refused.output).toContain('missing 2 declared state(s)');
    }
    const unplanned = await dispatch('chef/a', capture('unplanned', null));
    expect(unplanned.code).toBe(1);
    expect(unplanned.output).toContain('captured without --expect');
    expect(await codeOf('chef/a', join(sandbox, 'absent'))).toBe(1);
    // None of the refusals spent a round: both rounds are still there.
    expect(await codeOf('chef/a', capture('one', complete))).toBe(0);
    expect(await codeOf('chef/a', capture('two', complete))).toBe(0);
    expect(await codeOf('chef/a', capture('three', complete))).toBe(1);
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('keeps the count in a durable file under the state directory, readable by a later run', async () => {
    await dispatch('chef/a', capture('one', complete));
    const file = JSON.parse(readFileSync(join(stateDirectory, 'design-rounds.json'), 'utf8')) as {
      branches: Record<string, { rounds: unknown[] }>;
    };
    expect(file.branches['chef/a']?.rounds).toHaveLength(1);
    const status = await runRounds(
      ['status', '--branch', 'chef/a', '--state-directory', stateDirectory],
      dependencies,
    );
    expect(status.output).toBe('chef/a: 1 of 2 design-review rounds used.');
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('counts a branch named like an inherited key as an ordinary branch, and answers JSON', async () => {
    const result = await runRounds(
      [
        'dispatch',
        '--branch',
        'constructor',
        '--capture',
        capture('one', complete),
        '--head',
        'abcdef0',
        '--state-directory',
        stateDirectory,
        '--json',
      ],
      dependencies,
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ ok: true, round: 1, counted: true });
  });

  // spawn-free: the directory lock is stood in by a plain call, so no process starts
  test('refuses bad usage', async () => {
    const noBranch = await rejectionOf(runRounds(['dispatch'], dependencies));
    expect(noBranch).toBeInstanceOf(UsageError);
    expect((noBranch as Error).message).toContain('--branch is required');
    expect(
      await rejectionOf(runRounds(['nonsense', '--branch', 'x'], dependencies)),
    ).toBeInstanceOf(UsageError);
  });
});

const beforeSha = 'a'.repeat(40);
const afterSha = 'b'.repeat(40);
const added = {
  viewport: 'screens/added.png',
  status: 'added',
  before: null,
  after: 'changed/added/after.png',
  diff: null,
};

function comparison(input?: string, name = 'design-review-compare-42'): string {
  const directory = join(sandbox, name);
  mkdirSync(directory);
  if (input !== undefined) writeFileSync(join(directory, 'review-input.json'), input);
  return directory;
}

function reviewInput(screens: unknown[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    beforeSha,
    afterSha,
    autoPass: screens.length === 0,
    screens,
    ...overrides,
  });
}

function dispatchDiff(directory: string, extra: string[] = [], head = afterSha) {
  return runRounds(
    [
      'dispatch',
      '--branch',
      'chef/a',
      '--head',
      head,
      '--diff',
      directory,
      '--state-directory',
      stateDirectory,
      ...extra,
    ],
    dependencies,
  );
}

function writeImage(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'image');
}

describe('design-rounds dispatch from a comparison', () => {
  // spawn-free: dispatch uses the injected state directory and lock.
  test.each([
    { name: 'missing manifest', input: undefined, diagnostic: 'review-input.json' },
    { name: 'invalid JSON', input: '{', diagnostic: 'review-input.json' },
    { name: 'non-object input', input: 'null', diagnostic: 'JSON object' },
    {
      name: 'invalid beforeSha',
      input: reviewInput([], { beforeSha: 'abc' }),
      diagnostic: 'beforeSha',
    },
    {
      name: 'different head',
      input: reviewInput([], { afterSha: beforeSha }),
      diagnostic: 'afterSha',
    },
    { name: 'invalid screens', input: reviewInput([], { screens: {} }), diagnostic: 'screens' },
    {
      name: 'invalid viewport',
      input: reviewInput([{ ...added, viewport: 2 }]),
      diagnostic: 'viewport',
    },
    {
      name: 'missing autoPass',
      input: reviewInput([], { autoPass: undefined }),
      diagnostic: 'autoPass',
    },
    {
      name: 'empty with autoPass false',
      input: reviewInput([], { autoPass: false }),
      diagnostic: 'autoPass',
    },
    {
      name: 'nonempty with autoPass true',
      input: reviewInput([added], { autoPass: true }),
      diagnostic: 'autoPass',
    },
    {
      name: 'unchanged status',
      input: reviewInput([{ ...added, status: 'unchanged' }]),
      diagnostic: 'unchanged',
    },
    {
      name: 'unknown status',
      input: reviewInput([{ ...added, status: 'constructor' }]),
      diagnostic: 'constructor',
    },
    {
      name: 'missing required path',
      input: reviewInput([{ ...added, after: null }]),
      diagnostic: 'after PNG',
    },
    { name: 'missing image', input: reviewInput([added]), diagnostic: added.after },
    {
      name: 'parent traversal',
      input: reviewInput([{ ...added, after: '../outside.png' }]),
      diagnostic: 'outside the compare artifact',
    },
    {
      name: 'escaping symlink',
      input: reviewInput([added]),
      diagnostic: 'outside the compare artifact',
    },
    {
      name: 'both modes',
      input: reviewInput([]),
      diagnostic: '--diff cannot be combined with --capture',
    },
  ])('refuses $name without writing round state', async ({ name, input, diagnostic }) => {
    await dispatch('chef/a', capture('prior', complete));
    const state = join(stateDirectory, 'design-rounds.json');
    const previous = readFileSync(state);
    const directory = comparison(input);
    writeImage(join(sandbox, 'outside.png'));
    if (name === 'escaping symlink') {
      mkdirSync(dirname(join(directory, added.after)), { recursive: true });
      symlinkSync(join(sandbox, 'outside.png'), join(directory, added.after));
    }
    const extra = name === 'both modes' ? ['--capture', join(sandbox, 'prior')] : [];
    const result = await dispatchDiff(directory, extra);
    expect(result.code).toBe(1);
    expect(result.output).toContain(diagnostic);
    expect(readFileSync(state)).toEqual(previous);
  });

  test('auto-passes even after the cap and leaves the round file byte-for-byte unchanged', async () => {
    await dispatch('chef/a', capture('first', complete));
    await dispatch('chef/a', capture('second', complete));
    const state = join(stateDirectory, 'design-rounds.json');
    const previous = readFileSync(state);
    const result = await dispatchDiff(comparison(reviewInput([])));
    expect(result).toEqual({
      code: 0,
      output: 'AUTO_PASS: no screen changed; dispatch no reviewer',
    });
    expect(readFileSync(state)).toEqual(previous);
  });

  test('auto-passes the first no-change comparison without creating round state', async () => {
    const result = await dispatchDiff(comparison(reviewInput([])));
    expect(result).toEqual({
      code: 0,
      output: 'AUTO_PASS: no screen changed; dispatch no reviewer',
    });
    expect(existsSync(stateDirectory)).toBe(false);
  });

  test('counts comparison evidence and prints only selected images in review order', async () => {
    const screens = [
      {
        viewport: 'screens/changed.png',
        status: 'changed',
        before: 'changed/changed/before.png',
        after: 'changed/changed/after.png',
        diff: 'changed/changed/diff.png',
        boundingBox: { x: 0, y: 0, width: 1, height: 1 },
      },
      added,
      {
        viewport: 'screens/removed.png',
        status: 'removed',
        before: 'changed/removed/before.png',
        after: null,
        diff: null,
      },
      {
        viewport: 'screens/resized.png',
        status: 'resized',
        before: 'changed/resized/before.png',
        after: 'changed/resized/after.png',
        diff: null,
      },
    ];
    const directory = comparison(reviewInput(screens));
    const images = [
      'changed/changed/before.png',
      'changed/changed/after.png',
      'changed/changed/diff.png',
      'changed/added/after.png',
      'changed/removed/before.png',
      'changed/resized/before.png',
      'changed/resized/after.png',
    ];
    for (const path of [...images, 'screens/unchanged.png', 'screens/changed.full.png'])
      writeImage(join(directory, path));
    const result = await dispatchDiff(directory);
    expect(result).toEqual({
      code: 0,
      output: images.map((image) => join(realpathSync(directory), image)).join('\n'),
    });
    const again = await dispatchDiff(directory, ['--json']);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.output)).toMatchObject({ round: 1, counted: false, repeat: true });
    const state = JSON.parse(readFileSync(join(stateDirectory, 'design-rounds.json'), 'utf8'));
    expect(state).toMatchObject({
      branches: { 'chef/a': { rounds: [{ head: afterSha, capture: directory }] } },
    });
    const narrowHead = 'c'.repeat(40);
    const narrow = await dispatch('chef/a', capture('second', complete), narrowHead);
    expect(narrow.output).toContain('narrow look');
    expect(await codeOf('chef/a', capture('third', complete))).toBe(1);
  });

  test('requires a comparison from the first reviewed head for a narrow correction', async () => {
    const correctedHead = 'c'.repeat(40);
    const other = {
      ...added,
      viewport: 'screens/still-added.png',
      after: 'changed/still-added/after.png',
    };
    const first = comparison(reviewInput([added, other]), 'first-comparison');
    for (const screen of [added, other]) writeImage(join(first, screen.after));
    const firstReview = await dispatchDiff(first);
    expect(firstReview.code).toBe(0);
    const state = join(stateDirectory, 'design-rounds.json');
    const original = readFileSync(state);
    const againstMain = comparison(
      reviewInput([added, other], { afterSha: correctedHead }),
      'against-main',
    );
    for (const screen of [added, other]) writeImage(join(againstMain, screen.after));
    const broad = await dispatchDiff(againstMain, [], correctedHead);
    expect(broad.code).toBe(1);
    expect(broad.output).toContain(afterSha);
    expect(readFileSync(state)).toEqual(original);
    const emptyAgainstMain = comparison(reviewInput([], { afterSha: correctedHead }), 'empty-main');
    const emptyWrongBaseline = await dispatchDiff(emptyAgainstMain, [], correctedHead);
    expect(emptyWrongBaseline.code).toBe(1);
    expect(emptyWrongBaseline.output).toContain(afterSha);
    expect(readFileSync(state)).toEqual(original);
    const matchingEmpty = comparison(
      reviewInput([], { beforeSha: afterSha, afterSha: correctedHead }),
      'empty-narrow',
    );
    expect(await dispatchDiff(matchingEmpty, [], correctedHead)).toEqual({
      code: 0,
      output: 'AUTO_PASS: no screen changed; dispatch no reviewer',
    });
    expect(readFileSync(state)).toEqual(original);

    const changed = {
      ...added,
      status: 'changed',
      before: 'changed/added/before.png',
      diff: 'changed/added/diff.png',
    };
    const narrow = comparison(
      reviewInput([changed], { beforeSha: afterSha, afterSha: correctedHead }),
      'narrow',
    );
    for (const image of [changed.before, changed.after, changed.diff])
      writeImage(join(narrow, image));
    expect(await dispatchDiff(narrow, [], correctedHead)).toEqual({
      code: 0,
      output: [changed.before, changed.after, changed.diff]
        .map((image) => join(realpathSync(narrow), image))
        .join('\n'),
    });
    const broadRepeat = await dispatchDiff(againstMain, [], correctedHead);
    expect(broadRepeat.code).toBe(1);
    const emptyRepeat = await dispatchDiff(emptyAgainstMain, [], correctedHead);
    expect(emptyRepeat.code).toBe(1);
    const repeat = await dispatchDiff(narrow, ['--json'], correctedHead);
    expect(JSON.parse(repeat.output)).toMatchObject({ round: 2, counted: false, repeat: true });
  });
});
