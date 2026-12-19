import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as filesystem from 'node:fs';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PNG } from 'pngjs';

import { runVisualDiff } from '../../components/examples/browser/fixture-support/scripts/visual-diff.ts';
import { run, verdictFileProblems } from './design-verdict.ts';

const HEAD = 'a'.repeat(40);

function withDirectory(body: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'design-verdict-'));
  try {
    body(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('rejects malformed design rows', () => {
  expect(verdictFileProblems('11a | matches')[0]).toContain('expected');
  expect(verdictFileProblems('')).toEqual(['the verdicts file has no rows']);
  expect(verdictFileProblems('11a | drifted |')[0]).toContain('drifted needs evidence');
});

const CAPTURE_BEFORE = 'b'.repeat(40);
const FIXTURE_BEFORE = 'c'.repeat(40);
const ROWS = '11a | matches |\r\n';
const SCREENS = [
  { viewport: 'runs', status: 'changed' },
  { viewport: 'activity', status: 'added' },
  { viewport: 'settings', status: 'removed' },
  { viewport: 'inbox', status: 'resized' },
  { viewport: 'home', status: 'unchanged' },
] as const;
const COUNTS = { changed: 1, added: 1, removed: 1, resized: 1, unchanged: 1 };
const SCREEN_ROWS =
  'runs | better |\r\nactivity | same |\r\nsettings | same |\r\ninbox | same |\r\n';

function comparisonInputs(directory: string) {
  const rows = join(directory, 'rows.txt');
  const state = join(directory, 'state');
  writeFileSync(rows, ROWS);
  const writeSource = (source: 'capture' | 'fixture') => {
    const report = join(directory, `${source}.json`);
    const screens = join(directory, `${source}.txt`);
    const beforeSha = source === 'capture' ? CAPTURE_BEFORE : FIXTURE_BEFORE;
    const data = {
      beforeSha,
      afterSha: HEAD,
      counts: COUNTS,
      screens:
        source === 'capture' ? SCREENS : SCREENS.map((item) => ({ ...item, component: 'button' })),
    };
    writeFileSync(report, `${JSON.stringify(data, null, 2)}\r\n`);
    writeFileSync(screens, SCREEN_ROWS);
    return {
      report,
      screens,
      data,
      arguments: [`--${source}-diff`, report, `--${source}-screens`, screens],
    };
  };
  const capture = writeSource('capture');
  const fixture = writeSource('fixture');
  const argv = ['record', '--head', HEAD, '--file', rows, '--state-directory', state];
  const target = join(state, 'design-verdicts');
  const output = (suffix: string) => join(target, `${HEAD}.${suffix}`);
  return { argv, capture, fixture, rows, target, output };
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('design-verdict comparison', () => {
  test.each(['capture', 'ledger', 'exclusions', 'base'])(
    'rejects the retired --%s option',
    (flag) => {
      withDirectory((directory) => {
        const { argv, capture, target } = comparisonInputs(directory);
        expect(() => run([...argv, ...capture.arguments, `--${flag}`, 'unused'])).toThrow(
          `Unknown option --${flag}`,
        );
        expect(existsSync(target)).toBe(false);
      });
    },
  );

  test.each(['fixture-diff', 'fixture-screens'])(
    'requires the other fixture option with --%s',
    (flag) => {
      withDirectory((directory) => {
        const { argv, capture, target } = comparisonInputs(directory);
        expect(() => run([...argv, ...capture.arguments, `--${flag}`, 'unused'])).toThrow(
          '--fixture-diff and --fixture-screens must be supplied together',
        );
        expect(existsSync(target)).toBe(false);
      });
    },
  );

  describe.each(['capture', 'fixture'] as const)('%s source', (source) => {
    test.each([
      ['missing', SCREEN_ROWS.replace('runs | better |\r\n', ''), 'missing verdict for runs'],
      ['duplicate', `${SCREEN_ROWS}runs | same |\n`, 'duplicate verdict for runs'],
      ['unknown', `${SCREEN_ROWS}other | same |\n`, 'unknown viewport other'],
      ['unchanged', `${SCREEN_ROWS}home | same |\n`, 'unchanged viewport home'],
      ['unknown verdict', SCREEN_ROWS.replace('better', 'okay'), 'unknown verdict "okay"'],
      ['evidence missing', SCREEN_ROWS.replace('better', 'regressed'), 'regressed needs evidence'],
      ['unsure evidence missing', SCREEN_ROWS.replace('better', 'unsure'), 'unsure needs evidence'],
    ])('refuses %s screen verdicts', (_case, screenRows, message) => {
      withDirectory((directory) => {
        const inputs = comparisonInputs(directory);
        writeFileSync(inputs[source].screens, screenRows);
        const result = run([
          ...inputs.argv,
          ...inputs.capture.arguments,
          ...inputs.fixture.arguments,
        ]);
        expect(result.code).toBe(1);
        expect(result.output).toContain(`${source}: `);
        expect(result.output).toContain(message);
        expect(existsSync(inputs.target)).toBe(false);
      });
    });

    test('refuses a report for a different head', () => {
      withDirectory((directory) => {
        const inputs = comparisonInputs(directory);
        const { report, data } = inputs[source];
        writeFileSync(report, JSON.stringify({ ...data, afterSha: CAPTURE_BEFORE }));
        const result = run([
          ...inputs.argv,
          ...inputs.capture.arguments,
          ...inputs.fixture.arguments,
        ]);
        expect(result.code).toBe(1);
        expect(result.output).toContain(`${source}: report afterSha`);
        expect(existsSync(inputs.target)).toBe(false);
      });
    });
  });

  test.each([false, true])(
    'records exact input bytes and source metadata (fixture=%s)',
    (withFixture) => {
      withDirectory((directory) => {
        const { argv, capture, fixture, rows, target, output } = comparisonInputs(directory);
        const sources = withFixture ? { capture, fixture } : { capture };
        const files = ['comparison.json', 'verdicts'];
        const expected = { capture: null, fixture: null } as Record<string, unknown>;
        expect(
          run([...argv, ...Object.values(sources).flatMap((source) => source.arguments)]).code,
        ).toBe(0);
        for (const [name, source] of Object.entries(sources)) {
          const reportName = `${name}-diff.json`;
          const screensName = `${name}-screens.txt`;
          files.push(reportName, screensName);
          const report = readFileSync(source.report);
          const screens = readFileSync(source.screens);
          expect(readFileSync(output(reportName))).toEqual(report);
          expect(readFileSync(output(screensName))).toEqual(screens);
          expected[name] = {
            beforeSha: source.data.beforeSha,
            reportDigest: digest(report),
            screensDigest: digest(screens),
            counts: COUNTS,
            regressed: [],
            unsure: [],
          };
        }
        expect(readdirSync(target).toSorted()).toEqual(
          files.map((file) => `${HEAD}.${file}`).toSorted(),
        );
        expect(readFileSync(output('verdicts'))).toEqual(readFileSync(rows));
        expect(JSON.parse(readFileSync(output('comparison.json'), 'utf8'))).toEqual({
          head: HEAD,
          pass: true,
          sources: expected,
        });
      });
    },
  );

  test.each([
    ['capture', 'regressed'],
    ['fixture', 'unsure'],
  ] as const)('records a failing comparison for a %s screen verdict of %s', (source, verdict) => {
    withDirectory((directory) => {
      const inputs = comparisonInputs(directory);
      writeFileSync(
        inputs[source].screens,
        SCREEN_ROWS.replace('better |', `${verdict} | Check the diff image`),
      );
      const result = run([
        ...inputs.argv,
        ...inputs.capture.arguments,
        ...inputs.fixture.arguments,
      ]);
      expect(result.code).toBe(0);
      expect(JSON.parse(readFileSync(inputs.output('comparison.json'), 'utf8'))).toMatchObject({
        head: HEAD,
        pass: false,
        sources: {
          [source]: {
            regressed: verdict === 'regressed' ? ['runs'] : [],
            unsure: verdict === 'unsure' ? ['runs'] : [],
          },
        },
      });
    });
  });

  test.each(['empty', 'missing', 'omitted'])(
    'records zero-byte screen evidence when %s',
    (kind) => {
      withDirectory((directory) => {
        const { argv, capture, fixture, output } = comparisonInputs(directory);
        const noChanges = { changed: 0, added: 0, removed: 0, resized: 0, unchanged: 1 };
        for (const source of [capture, fixture]) {
          writeFileSync(
            source.report,
            JSON.stringify({ ...source.data, counts: noChanges, screens: [SCREENS[4]] }),
          );
          if (kind === 'empty') writeFileSync(source.screens, '');
          else rmSync(source.screens);
        }
        const captureArguments =
          kind === 'omitted' ? capture.arguments.slice(0, 2) : capture.arguments;
        const result = run([...argv, ...captureArguments, ...fixture.arguments]);
        expect(result.code).toBe(0);
        const empty = Buffer.alloc(0);
        expect(readFileSync(output('capture-screens.txt'))).toEqual(empty);
        expect(readFileSync(output('fixture-screens.txt'))).toEqual(empty);
        const expected = {
          screensDigest: digest(empty),
          counts: noChanges,
          regressed: [],
          unsure: [],
        };
        expect(JSON.parse(readFileSync(output('comparison.json'), 'utf8'))).toMatchObject({
          pass: true,
          sources: { capture: expected, fixture: expected },
        });
      });
    },
  );

  test('replaces evidence for the same head and removes the omitted fixture evidence', () => {
    withDirectory((directory) => {
      const { argv, capture, fixture, rows, output } = comparisonInputs(directory);
      expect(run([...argv, ...capture.arguments, ...fixture.arguments]).code).toBe(0);
      const updatedReport = JSON.stringify({ ...capture.data, beforeSha: FIXTURE_BEFORE });
      const updatedScreens = SCREEN_ROWS.replace('better |', 'unsure | Check the diff image');
      const updatedRows = '11a | deferred | tracked separately\n';
      writeFileSync(capture.report, updatedReport);
      writeFileSync(capture.screens, updatedScreens);
      writeFileSync(rows, updatedRows);
      expect(run([...argv, ...capture.arguments]).code).toBe(0);
      expect(readFileSync(output('capture-diff.json'), 'utf8')).toBe(updatedReport);
      expect(readFileSync(output('capture-screens.txt'), 'utf8')).toBe(updatedScreens);
      expect(readFileSync(output('verdicts'), 'utf8')).toBe(updatedRows);
      expect(existsSync(output('fixture-diff.json'))).toBe(false);
      expect(existsSync(output('fixture-screens.txt'))).toBe(false);
      expect(JSON.parse(readFileSync(output('comparison.json'), 'utf8'))).toMatchObject({
        head: HEAD,
        pass: false,
        sources: {
          capture: {
            beforeSha: FIXTURE_BEFORE,
            reportDigest: digest(Buffer.from(updatedReport)),
            screensDigest: digest(Buffer.from(updatedScreens)),
            unsure: ['runs'],
          },
          fixture: null,
        },
      });
    });
  });

  test('a refused replacement leaves every previous evidence file byte for byte unchanged', () => {
    withDirectory((directory) => {
      const { argv, capture, fixture, target, rows } = comparisonInputs(directory);
      const snapshot = () =>
        readdirSync(target)
          .toSorted()
          .map((file) => [file, readFileSync(join(target, file))]);
      expect(run([...argv, ...capture.arguments, ...fixture.arguments]).code).toBe(0);
      const previous = snapshot();
      writeFileSync(rows, '11a | matches | revised evidence\n');
      writeFileSync(capture.screens, SCREEN_ROWS.replace('better', 'same'));
      writeFileSync(fixture.screens, '');
      expect(run([...argv, ...capture.arguments, ...fixture.arguments]).code).toBe(1);
      expect(snapshot()).toEqual(previous);
    });
  });

  test.each(['directory collision', 'interrupted rename'])(
    'preserves a usable prior record after %s',
    (failure) => {
      withDirectory((directory) => {
        const { argv, capture, fixture, target, rows, output } = comparisonInputs(directory);
        const captureOnly = [...argv, ...capture.arguments];
        const withFixture = [...captureOnly, ...fixture.arguments];
        expect(run(captureOnly).code).toBe(0);
        const names = readdirSync(target).toSorted();
        const snapshot = () => names.map((name) => readFileSync(join(target, name)));
        const previous = snapshot();
        const updatedRows = '11a | matches | revised evidence\n';
        writeFileSync(rows, updatedRows);

        const blockedOutput = output('fixture-diff.json');
        const rename = filesystem.renameSync;
        let publishedRows: string | undefined;
        let publishedFixture: Buffer | undefined;
        if (failure === 'directory collision') mkdirSync(blockedOutput);
        const renameSpy = spyOn(filesystem, 'renameSync').mockImplementation((from, to) => {
          if (failure === 'interrupted rename' && to === output('comparison.json')) {
            publishedRows = readFileSync(output('verdicts'), 'utf8');
            publishedFixture = readFileSync(blockedOutput);
            throw new Error('simulated I/O failure publishing the comparison');
          }
          rename(from, to);
        });
        try {
          expect(() => run(withFixture)).toThrow(
            failure === 'directory collision'
              ? 'fixture-diff.json'
              : 'simulated I/O failure publishing the comparison',
          );
        } finally {
          renameSpy.mockRestore();
        }
        if (failure === 'interrupted rename') {
          expect(publishedRows).toBe(updatedRows);
          expect(publishedFixture).toEqual(readFileSync(fixture.report));
        }

        expect(snapshot()).toEqual(previous);
        expect(readdirSync(target).toSorted()).toEqual(
          failure === 'directory collision'
            ? [...names, `${HEAD}.fixture-diff.json`].toSorted()
            : names,
        );
        if (failure === 'directory collision') rmSync(blockedOutput, { recursive: true });
        expect(run(withFixture).code).toBe(0);
        expect(readFileSync(output('verdicts'), 'utf8')).toBe(updatedRows);
      });
    },
  );

  test('refuses a report whose counts do not cover its changed screens', () => {
    withDirectory((directory) => {
      const { argv, capture, target } = comparisonInputs(directory);
      writeFileSync(
        capture.report,
        JSON.stringify({ ...capture.data, counts: { ...COUNTS, changed: 0 } }),
      );
      const result = run([...argv, ...capture.arguments]);
      expect(result.code).toBe(1);
      expect(result.output).toContain('capture: report counts do not match its screens');
      expect(existsSync(target)).toBe(false);
    });
  });

  test('reports invalid rows and screen problems from both sources together', () => {
    withDirectory((directory) => {
      const { argv, capture, fixture, target, rows } = comparisonInputs(directory);
      writeFileSync(rows, '11a | better |\n');
      writeFileSync(capture.screens, SCREEN_ROWS.replace('better', 'acceptable'));
      writeFileSync(fixture.screens, '');
      const result = run([...argv, ...capture.arguments, ...fixture.arguments]);
      expect(result.code).toBe(1);
      expect(result.output).toContain('row 1: "better" is not one of');
      expect(result.output).toContain('capture: line 1: unknown verdict "acceptable"');
      for (const viewport of ['runs', 'activity', 'settings', 'inbox']) {
        expect(result.output).toContain(`fixture: missing verdict for ${viewport}`);
      }
      expect(existsSync(target)).toBe(false);
    });
  });
});

test('records the visual diff CLI report without rewriting it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'design-verdict-visual-diff-'));
  try {
    const { argv, capture, fixture, output } = comparisonInputs(directory);
    const before = join(directory, 'before');
    const after = join(directory, 'after');
    const out = join(directory, 'diff');
    for (const [root, sha] of [
      [before, FIXTURE_BEFORE],
      [after, HEAD],
    ] as const) {
      const images = join(root, 'capture', 'button');
      mkdirSync(images, { recursive: true });
      writeFileSync(join(root, 'run.json'), JSON.stringify({ sha, exitCode: 0, shards: 6 }));
      writeFileSync(join(images, 'primary.png'), PNG.sync.write(new PNG({ width: 1, height: 1 })));
    }
    expect(
      await runVisualDiff([
        '--before',
        before,
        '--after',
        after,
        '--before-sha',
        FIXTURE_BEFORE,
        '--after-sha',
        HEAD,
        '--out',
        out,
        '--require-identical',
      ]),
    ).toBe(0);
    const report = join(out, 'diff-report.json');
    writeFileSync(fixture.screens, '');
    expect(
      run([
        ...argv,
        ...capture.arguments,
        '--fixture-diff',
        report,
        '--fixture-screens',
        fixture.screens,
      ]).code,
    ).toBe(0);
    expect(readFileSync(output('fixture-diff.json'))).toEqual(readFileSync(report));
    expect(
      JSON.parse(readFileSync(output('comparison.json'), 'utf8')).sources.fixture,
    ).toMatchObject({
      beforeSha: FIXTURE_BEFORE,
      counts: { unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
