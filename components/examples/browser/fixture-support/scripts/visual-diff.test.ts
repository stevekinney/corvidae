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

import { diffReport } from '../../../../../scripts/chef/design-verdict.ts';
import {
  FIXTURE_RASTERIZATION_FLAG,
  FIXTURE_RASTERIZATION_SWITCHES,
} from './historical-capture.ts';
import { fixtureSlugsAtRevision, planFixtureComparison } from './visual-diff-selection.ts';
import { runVisualDiff } from './visual-diff.ts';

const beforeSha = 'a'.repeat(40);
const afterSha = 'b'.repeat(40);
const directories: string[] = [];

test('finds fixture slugs in declarations distributed across workspaces', () => {
  const paths = [
    'components/button/browser/fixture-declarations.ts',
    'components/button/browser/fixtures/button.svelte',
    'packages/backchannel-svelte/browser/fixture-declarations.ts',
    'packages/backchannel-svelte/browser/fixtures/backchannel-svelte.svelte',
  ];
  const slugs = fixtureSlugsAtRevision(([program, command, revision]) => {
    expect(program).toBe('git');
    if (command === 'ls-tree') return { code: 0, stdout: paths.join('\0'), stderr: '' };
    if (command === 'show') {
      const name = revision?.includes('backchannel-svelte') ? 'backchannel-svelte' : 'button';
      return {
        code: 0,
        stdout: `export const fixtures = { '${name}': ['assertion'] } as const;`,
        stderr: '',
      };
    }
    throw new Error(`Unexpected Git operation ${command}`);
  }, beforeSha);
  expect([...slugs].toSorted()).toEqual(['backchannel-svelte', 'button']);
});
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

function focusedComparison(armComponentSlugs = { before: ['button'], after: ['button'] }) {
  const { args, out } = comparison();
  const directory = dirname(out);
  const selection = join(directory, 'selection.json');
  writeFileSync(
    selection,
    JSON.stringify({
      changedInterfacePaths: [],
      selectedSpecifications: [],
      fixtureComponentSlugs: [
        ...new Set([...armComponentSlugs.before, ...armComponentSlugs.after]),
      ].toSorted(),
      armComponentSlugs,
    }),
  );
  for (const [arm, sha] of [
    ['before', beforeSha],
    ['after', afterSha],
  ] as const) {
    const run = join(directory, arm);
    const slugs = armComponentSlugs[arm];
    rmSync(join(run, 'capture', 'button'), { recursive: true });
    if (slugs.length === 0) {
      rmSync(run, { recursive: true });
      continue;
    }
    const scope = slugs.join(',');
    const image = new PNG({ width: 2, height: 1 });
    image.data.fill(255);
    const images = slugs.map((slug) => `${slug}/primary.png`);
    for (const screen of images) {
      const path = join(run, 'capture', screen);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, PNG.sync.write(image));
    }
    writeFileSync(join(run, 'expected-images.txt'), `${images.join('\n')}\n`);
    writeFileSync(
      join(run, 'run.json'),
      JSON.stringify({
        sha,
        exitCode: 0,
        shards: 6,
        requestedScope: scope,
        componentScope: scope,
        chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
        imageCount: images.length,
      }),
    );
    cpSync(run, join(directory, `${arm}-repeat`), { recursive: true });
  }
  const beforeRepeat = join(directory, 'before-repeat');
  const afterRepeat = join(directory, 'after-repeat');
  return {
    out,
    selection,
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
  'single-switch',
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
  if (failure === 'single-switch')
    writeFileSync(
      receipt,
      JSON.stringify({ ...record, chromiumRasterizationFlag: FIXTURE_RASTERIZATION_SWITCHES[0] }),
    );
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

test.each(['before', 'after'] as const)(
  'refuses a %s render made with only the first Chromium switch, so it is never compared against a new one',
  async (arm) => {
    const { args, out } = focusedComparison();
    const receipt = join(dirname(out), arm, 'run.json');
    const record = JSON.parse(readFileSync(receipt, 'utf8'));
    expect(record.chromiumRasterizationFlag).toBe(FIXTURE_RASTERIZATION_FLAG);
    writeFileSync(
      receipt,
      JSON.stringify({ ...record, chromiumRasterizationFlag: FIXTURE_RASTERIZATION_SWITCHES[0] }),
    );
    const errors: string[] = [];
    expect(await runVisualDiff(args, (error) => errors.push(error))).toBe(1);
    expect(errors.join('')).toContain('chromiumRasterizationFlag');
    expect(existsSync(out)).toBe(false);
  },
);

const changing = 'segmented-control';
// The workspace a changed component lives in: core, or the family workspace it moved to.
let componentWorkspace = 'core';
const componentPath = (name: string) =>
  `components/${componentWorkspace}/src/components/${name}/${name}.svelte`;
const declarations = 'testing/browser-fixtures/src/app-fixture-declarations.ts';
const packageDeclarations = 'components/chat/browser/fixture-declarations.ts';

const fixturePath = (): string => componentPath(changing).replace('.svelte', '-fixtures.ts');
const validFixture = "export default [{ name: 'primary', props: { label: 'Café' } }];";

function planStructuralChange(
  added: boolean,
  mixed: boolean,
  components: string,
  absentSource?: string,
  /** Exact renames in the diff: both sides are listed as changed, as `--no-renames` does. */
  moves: readonly (readonly [string, string])[] = [],
  /** Whether the segmented control is also edited, or only the moves change. */
  edited = true,
) {
  const changed = [
    ...(edited ? [absentSource === undefined ? componentPath(changing) : fixturePath()] : []),
    ...(mixed ? [componentPath('button')] : []),
    ...moves.flat(),
  ];
  return planFixtureComparison(
    beforeSha,
    afterSha,
    components,
    { full_run_rules: [] },
    ([program, subcommand, ...args], options) => {
      expect(program).toBe('git');
      const revision = args.at(-1);
      let stdout: string;
      switch (subcommand) {
        case 'ls-tree':
          if (revision === undefined) throw new Error('Missing fixture revision');
          expect([beforeSha, afterSha]).toContain(revision);
          stdout = [
            declarations,
            packageDeclarations,
            ...(absentSource === undefined ? [] : [fixturePath()]),
            ...['button', 'accordion', 'unregistered', changing].map(
              (slug) => `testing/browser-fixtures/src/fixtures/${slug}.svelte`,
            ),
          ].join('\0');
          break;
        case 'cat-file': {
          const request = options?.input;
          if (request === undefined) throw new Error('Missing Git batch input');
          expect(args).toEqual(['--batch']);
          expect([beforeSha, afterSha].map((sha) => `${sha}:${fixturePath()}\n`)).toContain(
            request,
          );
          const source = request.startsWith(added ? afterSha : beforeSha)
            ? validFixture
            : (absentSource ?? '');
          stdout = `${'0'.repeat(40)} blob ${Buffer.byteLength(source)}\n${source}\n`;
          break;
        }
        case 'show':
          if (args[0]?.endsWith(`:${packageDeclarations}`)) {
            stdout = "export const packageFixtures = { button: ['assertion'] } as const;";
          } else {
            expect(args[0]?.endsWith(`:${declarations}`)).toBe(true);
            stdout = `
              import { packageFixtures as chatFixtures } from '../../../${packageDeclarations}';
              export const appFixtureDeclarations = {
                ...chatFixtures, accordion: ['assertion'],
                ${absentSource === undefined && args[0]?.startsWith(added ? afterSha : beforeSha) ? "'segmented-control': ['assertion']," : ''}
              } as const;
            `;
          }
          break;
        case 'diff':
          expect(args.slice(-2)).toEqual([beforeSha, afterSha]);
          stdout = args.includes('--name-status')
            ? moves.map(([source, destination]) => `R100\0${source}\0${destination}\0`).join('')
            : changed.join('\0');
          break;
        default:
          throw new Error(`Unexpected Git read ${subcommand}`);
      }
      return { code: 0, stdout, stderr: '' };
    },
  );
}

test.each([
  [true, false, undefined],
  [false, false, undefined],
  [true, true, undefined],
  [false, true, undefined],
  [true, false, "export const helper = 'Café';"],
  [false, true, "export const helper = 'Café';"],
] as const)(
  'plans and compares structural fixture evidence (added=%s, mixed=%s, absent source=%s)',
  async (added, mixed, absentSource) => {
    const common = mixed ? ['button'] : [];
    const withFixture = [...common, changing];
    const planned = planStructuralChange(
      added,
      mixed,
      withFixture.toReversed().join(','),
      absentSource,
    );
    expect(planned.armComponentSlugs).toEqual({
      before: added ? common : withFixture,
      after: added ? withFixture : common,
    });
    if (absentSource !== undefined) expect(planned.changedInterfacePaths).toContain(fixturePath());
    const { args, out, selection } = focusedComparison(planned.armComponentSlugs);
    writeFileSync(selection, JSON.stringify(planned));
    expect(await runVisualDiff(args)).toBe(0);
    const report = JSON.parse(readFileSync(join(out, 'diff-report.json'), 'utf8'));
    const viewport = `${changing}/primary.png`;
    const status = added ? 'added' : 'removed';
    expect(report.screens).toContainEqual({ viewport, status, component: changing });
    expect(diffReport.parse(report).counts).toEqual({
      unchanged: common.length,
      added: Number(added),
      removed: Number(!added),
      resized: 0,
      changed: 0,
    });
    expect(existsSync(join(out, 'changed', viewport, 'before.png'))).toBe(!added);
    expect(existsSync(join(out, 'changed', viewport, 'after.png'))).toBe(added);
    expect(existsSync(join(out, 'changed', 'button'))).toBe(false);
    expect(existsSync(join(out, 'drift'))).toBe(false);
    expect(report.repeatEvidence.status).toBe('stable');
    if (!mixed) {
      const arm = added ? 'before' : 'after';
      const absence = { sha: added ? beforeSha : afterSha, absent: true, imageCount: 0 };
      expect(report.scope.renders[arm]).toEqual(absence);
      expect(report.repeatEvidence.renders[arm]).toEqual(absence);
    }
  },
);

test('selects a fixture declaration changed inside a family workspace', () => {
  componentWorkspace = changing;
  try {
    const planned = planStructuralChange(false, false, changing, "export const helper = 'Café';");
    expect(planned.armComponentSlugs).toEqual({ before: [changing], after: [] });
    expect(planned.changedInterfacePaths).toContain(
      `components/${changing}/src/components/${changing}/${changing}-fixtures.ts`,
    );
  } finally {
    componentWorkspace = 'core';
  }
});

test('refuses a malformed default fixture instead of treating it as absent', () => {
  expect(() => planStructuralChange(false, false, changing, 'export default 42;')).toThrow(
    'non-literal default export',
  );
});

// A button file exactly renamed inside its own component: both sides are listed as changed.
const buttonMove = [
  componentPath('button'),
  componentPath('button').replace('.svelte', '-moved.svelte'),
] as const;

test('a mixed exact move and edit selects exactly the edited component', () => {
  const selected = planStructuralChange(true, false, changing, undefined, [buttonMove]);
  expect(selected.fixtureComponentSlugs).toEqual([changing]);
  expect(selected.changedInterfacePaths).toEqual([componentPath(changing)]);
  // The moved component is no witness of this change: selecting it too is outside the plan.
  expect(() =>
    planStructuralChange(true, false, `button,${changing}`, undefined, [buttonMove]),
  ).toThrow('outside the evidence plan');
});

test('a pure exact move needs no fixture slug', () => {
  // Any registered selection is allowed: nothing changed but the move, so no slug is required.
  const planned = planStructuralChange(true, false, 'button', undefined, [buttonMove], false);
  expect(planned.changedInterfacePaths).toEqual([]);
  expect(planned.fixtureComponentSlugs).toEqual(['button']);
});

test('refuses an unregistered selector and an omitted required component', () => {
  expect(() => planStructuralChange(true, false, 'unregistered')).toThrow(
    'Unknown fixture component',
  );
  expect(() => planStructuralChange(false, false, 'button')).toThrow(
    'must include segmented-control',
  );
  expect(() => planStructuralChange(true, true, 'accordion,button')).toThrow(
    'requires the scheduled Main workflow',
  );
});

test.each([
  'forged absence',
  'wrong scope',
  'failed',
  'incomplete',
  'missing',
  'both absent',
] as const)('refuses %s in a structural comparison before writing anything', async (failure) => {
  const empty = failure === 'both absent';
  const { args, out, selection, afterRepeat } = focusedComparison({
    before: [],
    after: empty ? [] : [changing],
  });
  const receipt = join(afterRepeat, 'run.json');
  if (empty) {
    const selected = JSON.parse(readFileSync(selection, 'utf8'));
    writeFileSync(selection, JSON.stringify({ ...selected, fixtureComponentSlugs: [changing] }));
  } else if (failure === 'forged absence') {
    mkdirSync(args[1]!);
  } else if (failure === 'wrong scope' || failure === 'failed') {
    const record = JSON.parse(readFileSync(receipt, 'utf8'));
    writeFileSync(
      receipt,
      JSON.stringify({
        ...record,
        ...(failure === 'failed' ? { exitCode: 1 } : { componentScope: 'button' }),
      }),
    );
  } else if (failure === 'incomplete') {
    rmSync(join(afterRepeat, 'capture', changing, 'primary.png'));
  } else {
    rmSync(afterRepeat, { recursive: true });
  }
  expect(await runVisualDiff(args, () => {})).toBe(1);
  expect(existsSync(out)).toBe(false);
});
