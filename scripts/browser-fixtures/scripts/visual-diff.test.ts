import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { PNG } from 'pngjs';

import { diffReport } from '../../chef/design-verdict.ts';
import { runVisualDiff } from './visual-diff.ts';

const beforeSha = 'a'.repeat(40);
const afterSha = 'b'.repeat(40);
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function comparison() {
  const directory = mkdtempSync(join(tmpdir(), 'fixture-diff-test-'));
  directories.push(directory);
  const out = join(directory, 'diff');
  const before = join(directory, 'before');
  const after = join(directory, 'after');
  const record = (side: string, value: unknown) =>
    writeFileSync(join(directory, side, 'run.json'), JSON.stringify(value));
  for (const [side, sha] of [
    ['before', beforeSha],
    ['after', afterSha],
  ] as const) {
    const capture = join(directory, side, 'capture', 'button');
    mkdirSync(capture, { recursive: true });
    record(side, { sha, exitCode: 0, shards: 6 });
    for (const name of ['changed', 'same', 'resized', side === 'before' ? 'removed' : 'added']) {
      const width = name === 'resized' && side === 'after' ? 2 : 1;
      const image = new PNG({ width, height: 1 });
      image.data.fill(255);
      if (name === 'changed' && side === 'after') image.data[0] = 254;
      const path = join(capture, `${name}.png`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, PNG.sync.write(image));
    }
  }
  const args = [
    '--before',
    before,
    '--after',
    after,
    '--before-sha',
    beforeSha,
    '--after-sha',
    afterSha,
    '--out',
    out,
  ];
  return { args, out, record };
}

test('compares exact RGBA pixels and publishes only changed image evidence', async () => {
  const { args, out } = comparison();
  expect(await runVisualDiff(args)).toBe(0);
  const output = JSON.parse(readFileSync(join(out, 'diff-report.json'), 'utf8'));
  expect(diffReport.parse(output).counts).toEqual({
    unchanged: 1,
    changed: 1,
    added: 1,
    removed: 1,
    resized: 1,
  });
  expect(output.screens).toContainEqual({
    viewport: 'button/changed.png',
    component: 'button',
    status: 'changed',
    changedPixels: 1,
    ratio: 1,
    boundingBox: { x: 0, y: 0, width: 1, height: 1 },
  });
  const image = (screen: string, file: string) =>
    join(out, 'changed', 'button', screen, `${file}.png`);
  expect(existsSync(image('same.png', 'before'))).toBe(false);
  for (const file of ['before', 'after', 'diff'])
    expect(existsSync(image('changed.png', file))).toBe(true);
  expect(existsSync(image('added.png', 'before'))).toBe(false);
  expect(existsSync(image('added.png', 'after'))).toBe(true);
  expect(existsSync(image('removed.png', 'before'))).toBe(true);
  expect(existsSync(image('removed.png', 'after'))).toBe(false);
  expect(PNG.sync.read(readFileSync(image('resized.png', 'before'))).width).toBe(1);
  expect(PNG.sync.read(readFileSync(image('resized.png', 'after'))).width).toBe(2);
});

test.each([
  ['before', { sha: beforeSha, exitCode: 1, shards: 6 }],
  ['after', { sha: afterSha, exitCode: 1, shards: 6 }],
  ['before', { sha: afterSha, exitCode: 0, shards: 6 }],
  ['after', { sha: beforeSha, exitCode: 0, shards: 6 }],
  ['after', { sha: afterSha, exitCode: 0, shards: 5 }],
] as const)('refuses an invalid %s receipt without writing evidence', async (side, invalid) => {
  const { args, out, record } = comparison();
  record(side, invalid);
  expect(await runVisualDiff(args, () => {})).toBe(1);
  expect(existsSync(out)).toBe(false);
});

test('strict comparison names every differing image', async () => {
  const { args } = comparison();
  const errors: string[] = [];
  expect(await runVisualDiff([...args, '--require-identical'], (error) => errors.push(error))).toBe(
    1,
  );
  expect(errors.join('').trim().split('\n').slice(1)).toEqual(
    ['added', 'changed', 'removed', 'resized'].map((name) => `button/${name}.png`),
  );
});
