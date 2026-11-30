import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

function focusedComparison() {
  const { args, out } = comparison();
  const directory = dirname(out);
  const selection = join(directory, 'selection.json');
  writeFileSync(
    selection,
    JSON.stringify({
      changedInterfacePaths: [],
      selectedSpecifications: [],
      fixtureComponentSlugs: ['button'],
    }),
  );
  for (const [arm, sha] of [
    ['before', beforeSha],
    ['after', afterSha],
  ] as const) {
    const run = join(directory, arm);
    rmSync(join(run, 'capture', 'button'), { recursive: true });
    mkdirSync(join(run, 'capture', 'button'));
    const image = new PNG({ width: 2, height: 1 });
    image.data.fill(255);
    writeFileSync(join(run, 'capture/button/primary.png'), PNG.sync.write(image));
    writeFileSync(join(run, 'expected-images.txt'), 'button/primary.png\n');
    writeFileSync(
      join(run, 'run.json'),
      JSON.stringify({
        sha,
        exitCode: 0,
        shards: 6,
        requestedScope: 'button',
        componentScope: 'button',
        chromiumRasterizationFlag: '--disable-skia-runtime-opts',
        imageCount: 1,
      }),
    );
    cpSync(run, join(directory, `${arm}-repeat`), { recursive: true });
  }
  const beforeRepeat = join(directory, 'before-repeat');
  const afterRepeat = join(directory, 'after-repeat');
  return {
    out,
    beforeRepeat,
    afterRepeat,
    args: [
      ...args,
      '--selection',
      selection,
      '--before-repeat',
      beforeRepeat,
      '--after-repeat',
      afterRepeat,
    ],
  };
}

test('an identical focused comparison proves both stable repeats and emits no crops', async () => {
  const { args, out } = focusedComparison();
  expect(await runVisualDiff([...args, '--require-identical'])).toBe(0);
  const report = JSON.parse(readFileSync(join(out, 'diff-report.json'), 'utf8'));
  expect(report.counts.unchanged).toBe(1);
  expect(report.repeatEvidence).toMatchObject({ status: 'stable', affected: [] });
  expect(existsSync(join(out, 'drift'))).toBe(false);
  expect(existsSync(join(out, 'changed'))).toBe(false);
});

test.each([false, true])(
  'publishes one-level repeat drift in strict and normal modes (strict=%s)',
  async (strict) => {
    const { args, out, afterRepeat } = focusedComparison();
    const path = join(afterRepeat, 'capture/button/primary.png');
    const original = readFileSync(path);
    const changed = PNG.sync.read(original);
    changed.data[0] = 254;
    const repeat = PNG.sync.write(changed);
    writeFileSync(path, repeat);
    const errors: string[] = [];
    if (strict) args.push('--require-identical');
    expect(await runVisualDiff(args, (message) => errors.push(message))).toBe(strict ? 1 : 0);
    if (strict) expect(errors.join('')).toContain('after repeat: button/primary.png');
    const report = JSON.parse(readFileSync(join(out, 'diff-report.json'), 'utf8'));
    expect(report.counts).toEqual({ unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 });
    const directory = join(out, 'drift/after/button/primary.png');
    const diff = readFileSync(join(directory, 'diff.png'));
    expect(readFileSync(join(directory, 'primary.png'))).toEqual(original);
    expect(readFileSync(join(directory, 'repeat.png')).equals(repeat)).toBe(true);
    expect([...PNG.sync.read(diff).data]).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    expect(report.repeatEvidence).toMatchObject({
      status: 'review-required',
      affected: [
        {
          arm: 'after',
          viewport: 'button/primary.png',
          changedPixels: 1,
          ratio: 0.5,
          boundingBox: { x: 0, y: 0, width: 1, height: 1 },
          digests: { primary: digest(original), repeat: digest(repeat), diff: digest(diff) },
        },
      ],
    });
    expect(existsSync(join(out, 'drift/before'))).toBe(false);
  },
);

test.each([
  'missing',
  'malformed',
  'reused',
  'wrong SHA',
  'shards',
  'scope',
  'inventory',
  'dimensions',
  'incomplete',
] as const)('refuses %s repeat evidence before producing output', async (failure) => {
  const { args, out, beforeRepeat } = focusedComparison();
  const receipt = join(beforeRepeat, 'run.json');
  const record = JSON.parse(readFileSync(receipt, 'utf8'));
  const image = join(beforeRepeat, 'capture/button/primary.png');
  if (failure === 'missing') args.splice(args.indexOf('--before-repeat'), 2);
  if (failure === 'reused') args[args.indexOf('--before-repeat') + 1] = args[1]!;
  if (failure === 'malformed') writeFileSync(receipt, '{');
  if (failure === 'wrong SHA') writeFileSync(receipt, JSON.stringify({ ...record, sha: afterSha }));
  if (failure === 'shards') writeFileSync(receipt, JSON.stringify({ ...record, shards: 5 }));
  if (failure === 'scope')
    writeFileSync(receipt, JSON.stringify({ ...record, componentScope: 'accordion' }));
  if (failure === 'inventory') {
    cpSync(image, join(dirname(image), 'other.png'));
    rmSync(image);
    writeFileSync(join(beforeRepeat, 'expected-images.txt'), 'button/other.png\n');
  }
  if (failure === 'dimensions')
    writeFileSync(image, PNG.sync.write(new PNG({ width: 1, height: 1 })));
  if (failure === 'incomplete')
    writeFileSync(
      join(beforeRepeat, 'expected-images.txt'),
      'button/primary.png\nbutton/missing.png\n',
    );
  expect(await runVisualDiff(args, () => {})).toBe(1);
  expect(existsSync(out)).toBe(false);
});
