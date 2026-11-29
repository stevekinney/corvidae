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

import { SWEEP_CATEGORIES } from './design-coverage.ts';
import { designDigest, designFingerprint } from './design-exclusions.ts';
import {
  designVerdictPath,
  failingVerdictRows,
  run,
  UsageError,
  verdictFileProblems,
} from './design-verdict.ts';

const HEAD = 'a'.repeat(40);

const SWEEP = SWEEP_CATEGORIES.map(
  (category) => `sweep | ${category} | clear | looked at every screen`,
);

/** A capture with one screen, and a complete ledger for it; `screenLine` replaces its verdict. */
function coverage(
  directory: string,
  screenLine = 'screen | screens/runs--1280--light.png | good | The runs list leads with each run and its status, readable at a glance.',
  extra: readonly string[] = [],
): string[] {
  const capture = join(directory, 'capture');
  mkdirSync(join(capture, 'screens'), { recursive: true });
  writeFileSync(join(capture, 'screens', 'runs--1280--light.png'), '');
  const ledger = join(directory, 'coverage-ledger.txt');
  writeFileSync(ledger, [screenLine, ...SWEEP, ...extra].join('\n'));
  return ['--capture', capture, '--ledger', ledger];
}

function withDirectory(body: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'design-verdict-'));
  try {
    body(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('design-verdict record', () => {
  test('writes a well-formed verdicts file into the state directory, never the worktree', () => {
    withDirectory((directory) => {
      const rows = join(directory, 'rows.txt');
      writeFileSync(rows, '11a | matches |\n11b | deferred | the issue defers it to COR-9\n');
      const state = join(directory, 'state');
      const result = run([
        'record',
        '--head',
        HEAD,
        '--file',
        rows,
        '--state-directory',
        state,
        ...coverage(directory),
      ]);
      expect(result.code).toBe(0);
      const target = designVerdictPath(state, HEAD);
      expect(readFileSync(target, 'utf8')).toContain('11b | deferred');
      expect(target.startsWith(state)).toBe(true);
      expect(failingVerdictRows(readFileSync(target, 'utf8'))).toEqual([]);
    });
  });

  test('refuses an unknown verdict word and writes nothing', () => {
    withDirectory((directory) => {
      const rows = join(directory, 'rows.txt');
      writeFileSync(rows, '11a | looks-fine | ok\n');
      const state = join(directory, 'state');
      const result = run([
        'record',
        '--head',
        HEAD,
        '--file',
        rows,
        '--state-directory',
        state,
        ...coverage(directory),
      ]);
      expect(result.code).toBe(1);
      expect(result.output).toContain('"looks-fine" is not one of');
      expect(existsSync(designVerdictPath(state, HEAD))).toBe(false);
    });
  });

  test('refuses a row that is not three fields, an empty file and a missing reason', () => {
    expect(verdictFileProblems('11a | matches')[0]).toContain(
      'expected "row-id | verdict | evidence"',
    );
    expect(verdictFileProblems('')).toEqual(['the verdicts file has no rows']);
    expect(verdictFileProblems('11a | drifted |')[0]).toContain('drifted needs evidence');
  });

  test('records a failing verdict and says landing will refuse it', () => {
    withDirectory((directory) => {
      const rows = join(directory, 'rows.txt');
      writeFileSync(rows, '11a | drifted | the card is 1950px wide\n');
      const result = run([
        'record',
        '--head',
        HEAD,
        '--file',
        rows,
        '--state-directory',
        join(directory, 'state'),
        ...coverage(directory),
      ]);
      expect(result.code).toBe(0);
      expect(result.output).toContain('landing refuses: 11a: drifted');
    });
  });

  test('needs the record command, a full head and a state directory', () => {
    expect(() => run(['write'])).toThrow(UsageError);
    expect(() => run(['record', '--head', 'abc', '--file', 'x', '--state-directory', 'y'])).toThrow(
      UsageError,
    );
    expect(() => run(['record', '--head', HEAD, '--file', 'x'])).toThrow(UsageError);
    expect(() => run(['record', '--head', HEAD, '--file', 'x', '--state-directory', 'y'])).toThrow(
      '--capture and --ledger are required',
    );
  });

  test('refuses a review whose coverage ledger skipped a capture, and writes nothing', () => {
    withDirectory((directory) => {
      const rows = join(directory, 'rows.txt');
      writeFileSync(rows, '11a | matches |\n');
      const state = join(directory, 'state');
      const flags = coverage(directory);
      writeFileSync(join(directory, 'capture', 'screens', 'runs-filter-open--1280--light.png'), '');
      const result = run([
        'record',
        '--head',
        HEAD,
        '--file',
        rows,
        '--state-directory',
        state,
        ...flags,
      ]);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        'no cold verdict for screens/runs-filter-open--1280--light.png',
      );
      expect(existsSync(designVerdictPath(state, HEAD))).toBe(false);
    });
  });

  test('a ledger that blocks approval records a failing coverage row, so landing refuses', () => {
    withDirectory((directory) => {
      const rows = join(directory, 'rows.txt');
      writeFileSync(rows, '11a | matches |\n');
      const state = join(directory, 'state');
      const flags = coverage(
        directory,
        'screen | screens/runs--1280--light.png | wrong | The filter form hides behind a disclosure and its last row floats off line.',
        ['state | the run menu opened | not captured'],
      );
      const result = run([
        'record',
        '--head',
        HEAD,
        '--file',
        rows,
        '--state-directory',
        state,
        ...flags,
      ]);
      expect(result.code).toBe(0);
      const recorded = readFileSync(designVerdictPath(state, HEAD), 'utf8');
      expect(failingVerdictRows(recorded)).toEqual(['coverage-ledger: unverified']);
      expect(recorded).toContain(
        'screens/runs--1280--light.png: wrong; state the run menu opened: not captured',
      );
      expect(existsSync(designVerdictPath(state, HEAD).replace(/\.verdicts$/, '.ledger'))).toBe(
        true,
      );
    });
  });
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
    'refuses mixing --%s with a comparison',
    (flag) => {
      withDirectory((directory) => {
        const { argv, capture, target } = comparisonInputs(directory);
        expect(() => run([...argv, ...capture.arguments, `--${flag}`, 'unused'])).toThrow(
          `--capture-diff cannot be combined with --${flag}`,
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

  test('switches modes only after validation and retires evidence for exactly the recorded head', () => {
    withDirectory((directory) => {
      const { argv, capture, fixture, target, output, rows } = comparisonInputs(directory);
      const coverageFlags = coverage(directory);
      const ledgerPath = join(directory, 'coverage-ledger.txt');
      const exclusions = join(directory, 'exclusions.json');
      const legacyRows = '11a | drifted | Existing spacing issue\n';
      const legacyLedger = readFileSync(ledgerPath, 'utf8');
      writeFileSync(rows, legacyRows);
      writeFileSync(
        exclusions,
        JSON.stringify({
          head: HEAD,
          base: CAPTURE_BEFORE,
          verdictDigest: designDigest(legacyRows),
          ledgerDigest: designDigest(legacyLedger),
          exclusions: [
            {
              fingerprint: designFingerprint('verdict', legacyRows.trimEnd()),
              baselineEvidence: 'Base capture shows the same spacing',
              ownerApproval: 'https://linear.app/lost-gradient/issue/COR-2736/example#comment-123',
              issue: 'https://linear.app/lost-gradient/issue/COR-2736/example',
            },
          ],
        }),
      );
      expect(
        run([...argv, ...coverageFlags, '--base', CAPTURE_BEFORE, '--exclusions', exclusions]).code,
      ).toBe(0);
      const unrelated = [
        `${CAPTURE_BEFORE}.comparison.json`,
        `${CAPTURE_BEFORE}.ledger`,
        `${HEAD}.notes`,
      ];
      for (const name of unrelated) writeFileSync(join(target, name), name);
      const snapshot = () =>
        readdirSync(target)
          .toSorted()
          .map((name) => [name, readFileSync(join(target, name))]);
      const priorLegacy = snapshot();
      writeFileSync(rows, ROWS);
      writeFileSync(capture.screens, '');
      expect(run([...argv, ...capture.arguments]).code).toBe(1);
      expect(snapshot()).toEqual(priorLegacy);

      writeFileSync(capture.screens, SCREEN_ROWS.replace('better |', 'regressed | See image'));
      expect(run([...argv, ...capture.arguments, ...fixture.arguments]).code).toBe(0);
      for (const suffix of ['ledger', 'rows', 'exclusions.json'])
        expect(existsSync(output(suffix))).toBe(false);
      const priorComparison = snapshot();
      writeFileSync(ledgerPath, '');
      expect(run([...argv, ...coverageFlags]).code).toBe(1);
      expect(snapshot()).toEqual(priorComparison);

      writeFileSync(ledgerPath, legacyLedger);
      expect(run([...argv, ...coverageFlags]).code).toBe(0);
      expect(readdirSync(target).toSorted()).toEqual(
        [...unrelated, `${HEAD}.ledger`, `${HEAD}.verdicts`].toSorted(),
      );
      for (const name of unrelated) expect(readFileSync(join(target, name), 'utf8')).toBe(name);
    });
  });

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
