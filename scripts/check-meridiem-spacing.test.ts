import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { collectEndToEndFiles, findMeridiemSpacingViolations } from './check-meridiem-spacing';

function inspect(source: string): { line: number; column: number }[] {
  const parsed = ts.createSourceFile('fixture.spec.ts', source, ts.ScriptTarget.Latest, true);
  return findMeridiemSpacingViolations(parsed).map(({ line, column }) => ({ line, column }));
}

describe('a plain space before AM or PM', () => {
  test.each([
    ['a single-quoted string', "await expect(row).toContainText('10:42 AM');"],
    ['a double-quoted string', 'await expect(row).toContainText("4:12 PM");'],
    ['a template literal without substitutions', 'const text = `Next Tue Nov 3, 3:00 AM`;'],
    ['a template literal with a substitution', 'const text = `${day}, 3:00 AM`;'],
    ['a template literal whose head holds the time', 'const text = `at 3:00 AM on ${day}`;'],
    ['a regular expression', 'await expect(row).toHaveText(/Started 10:45:50 AM/);'],
    ['a regular expression with a quantified digit', 'const time = /\\d+ PM/;'],
    ['lowercase', "const text = '9:00 am';"],
    ['a meridiem followed by punctuation', "const text = 'at 9:00 AM.';"],
  ])('is reported in %s', (_name, source) => {
    expect(inspect(source)).toHaveLength(1);
  });

  test('is reported at the line and column of the literal', () => {
    expect(inspect("const first = 1;\n  expect(row).toContainText('10:42 AM');")).toEqual([
      { line: 2, column: 29 },
    ]);
  });
});

describe('typed input', () => {
  test.each([
    ['fill', "await page.getByLabel('At').fill('3:00 AM');"],
    ['type', "await field.type('9:00 PM');"],
    ['pressSequentially', 'await field.pressSequentially(`9:00 AM`);'],
    ['insertText', "await page.keyboard.insertText('9:00 AM');"],
  ])('passed to %s is not reported', (_name, source) => {
    expect(inspect(source)).toEqual([]);
  });

  test('is still reported when the same text is expected', () => {
    expect(
      inspect("await field.fill('3:00 AM');\nawait expect(field).toHaveValue('3:00 AM');"),
    ).toEqual([{ line: 2, column: 33 }]);
  });
});

describe('accepted forms', () => {
  test.each([
    ['an escaped no-break space', "const text = '10:42\\u00a0AM';"],
    ['a braced escaped no-break space', "const text = '10:42\\u{a0}AM';"],
    ['a literal no-break space', "const text = '10:42 AM';"],
    ['a template literal with a no-break space', 'const text = `${day}, 3:00\\u00a0AM`;'],
    ['whitespace in a regular expression', 'const time = /Started 10:45:50\\sAM/;'],
    ['a no-break space in a regular expression', 'const time = /10:45\\u00a0AM/;'],
    ['a word that starts with AM', "const text = '9 AMPS';"],
    ['a word that starts with pm', "const text = '5 pmd';"],
    ['a meridiem with no digit before it', "const text = 'the AM shift';"],
    [
      'a comment with a time',
      '// the sample clock reads 9:40 AM\n/* and 10:46 PM */\nconst quiet = 1;',
    ],
    [
      'a doc comment with a time',
      '/**\n * Monday, Nov 2, 10:46 AM Central time.\n */\nconst quiet = 1;',
    ],
  ])('is not reported for %s', (_name, source) => {
    expect(inspect(source)).toEqual([]);
  });
});

describe('collectEndToEndFiles', () => {
  test('finds every ts file below the directory and skips dot and output directories', () => {
    const directory = mkdtempSync(join(tmpdir(), 'check-meridiem-spacing-'));
    try {
      mkdirSync(join(directory, 'nested'));
      mkdirSync(join(directory, 'test-results'));
      mkdirSync(join(directory, '.cache'));
      writeFileSync(join(directory, 'a.spec.ts'), '');
      writeFileSync(join(directory, 'helper.ts'), '');
      writeFileSync(join(directory, 'notes.md'), '');
      writeFileSync(join(directory, 'nested', 'b.spec.ts'), '');
      writeFileSync(join(directory, 'test-results', 'c.ts'), '');
      writeFileSync(join(directory, '.cache', 'd.ts'), '');

      const paths: string[] = [];
      collectEndToEndFiles(directory, paths);

      expect(paths.map((path) => relative(directory, path)).toSorted()).toEqual([
        'a.spec.ts',
        'helper.ts',
        join('nested', 'b.spec.ts'),
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
