import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  collectScannedFiles,
  FAILURE_ADVICE,
  findMiddleDotSeparators,
  SCANNED_DIRECTORIES,
  scannedKindOf,
} from './check-middle-dot-separators';

// The planted cases spell the character `DOT` and `plant` writes it out, so this file holds no
// literal middle dot for the guard's own scan to find.
function plant(source: string): string {
  return source.replaceAll('DOT', '\u00b7');
}

describe('middle-dot separators', () => {
  test('the advice names the space and weight or colour step, not a comma', () => {
    expect(FAILURE_ADVICE).toContain('a space and a weight or colour step');
    expect(FAILURE_ADVICE).not.toContain('Use a comma');
    expect(FAILURE_ADVICE).toContain('never a comma');
  });

  test.each([
    ['a string literal', "const label = 'Waiting on you DOT Chat';"],
    ['a template literal', 'const label = `${agent} DOT ${time}`;'],
    ['markup text', '<span>Chat DOT Tool runner</span>'],
    ['a lone separator element', '<span aria-hidden="true">DOT</span>'],
    ['a stylesheet content value', ".meta::before { content: 'DOT'; }"],
    ['a comment', '// "Done DOT refund not issued"'],
    ['a regular expression', 'expect(text).toMatch(/Chat\\s*DOT\\s*Tool/);'],
  ])('reports %s', (_name, source) => {
    expect(findMiddleDotSeparators(plant(`first line\n${source}`)).map((v) => v.line)).toEqual([2]);
  });

  test('reports each line that holds one', () => {
    const source = plant('a DOT b\nclean\nc DOT d DOT e');
    expect(findMiddleDotSeparators(source).map((violation) => violation.line)).toEqual([1, 3]);
  });

  test.each([
    ['a JavaScript escape', "const label = 'Chat \\u00b7 Tool runner';"],
    ['a braced JavaScript escape', "const label = 'Chat \\u{b7} Tool runner';"],
    ['a hexadecimal escape', "const label = 'Chat \\xb7 Tool runner';"],
    ['a CSS escape', ".meta::before { content: '\\00b7'; }"],
    ['a named HTML entity', '<span>Chat &middot; Tool runner</span>'],
    ['a decimal HTML entity', '<span>Chat &#183; Tool runner</span>'],
    ['a hexadecimal HTML entity', '<span>Chat &#xB7; Tool runner</span>'],
  ])('reports %s, which draws the same glyph', (_name, source) => {
    expect(findMiddleDotSeparators(source)).toHaveLength(1);
  });

  test('accepts a code point lookup, a comma, a bullet and a regular expression boundary', () => {
    expect(
      findMiddleDotSeparators(
        'expect(text).not.toContain(String.fromCodePoint(0xb7));\nChat, Tool runner\n• item\nconst pattern = /\\b7 days/;',
      ),
    ).toEqual([]);
  });

  // COR-2438: a stylesheet's `content: '\b7'` or `'\0b7 '` draws the dot and slipped past the scan,
  // which only knew the two-zero form.
  test.each([
    ['a one-digit CSS escape', ".meta > * + *::before { content: '\\b7'; }"],
    ['a padded CSS escape', ".meta > * + *::before { content: '\\0b7 '; }"],
    ['an escape with alternative text', ".meta::before { content: '\\b7' / ''; }"],
  ])('reports %s in a stylesheet', (_name, source) => {
    expect(findMiddleDotSeparators(source, 'stylesheet')).toHaveLength(1);
    expect(findMiddleDotSeparators(source, scannedKindOf('meta.css'))).toHaveLength(1);
  });

  test("reports a CSS escape in a component's style block, and not a regular expression in its script", () => {
    const component = [
      '<script lang="ts">',
      '  const week = /\\b7 days/;',
      '</script>',
      '<p>{week}</p>',
      '<style>',
      "  .meta > * + *::before { content: '\\b7'; }",
      '</style>',
    ].join('\n');
    expect(
      findMiddleDotSeparators(component, scannedKindOf('meta.svelte')).map((v) => v.line),
    ).toEqual([6]);
    expect(findMiddleDotSeparators(component, 'other')).toEqual([]);
  });

  test('accepts a line with an allow marker and a reason, on the line or the one above', () => {
    const reason = 'middle-dot-allowed: a quoted third-party fixture we must reproduce';
    expect(findMiddleDotSeparators(plant(`a DOT b // ${reason}`))).toEqual([]);
    expect(findMiddleDotSeparators(plant(`// ${reason}\na DOT b`))).toEqual([]);
  });

  test('reports a line whose allow marker has no real reason', () => {
    expect(findMiddleDotSeparators(plant('a DOT b // middle-dot-allowed: ok'))).toHaveLength(1);
  });
});

describe('scanned file discovery', () => {
  test('collects text files, skips binaries, dependencies, vendored builds and dot directories', () => {
    const directory = mkdtempSync(join(tmpdir(), 'middle-dot-scan-'));
    try {
      for (const path of [
        'src/component.svelte',
        'src/copy.ts',
        'README.md',
        'src/assets/social.png',
        'node_modules/dependency/index.js',
        'scripts/vendor/react/react.production.min.js',
        '.svelte-kit/generated.ts',
      ]) {
        mkdirSync(dirname(join(directory, path)), { recursive: true });
        writeFileSync(join(directory, path), 'x');
      }
      const paths: string[] = [];
      collectScannedFiles(directory, paths);
      expect(paths.map((path) => relative(directory, path)).toSorted()).toEqual([
        'README.md',
        'src/component.svelte',
        'src/copy.ts',
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('scan roots', () => {
  // Chat draws the composer hint, the queued label and the held answer line Interborough shows, so
  // a separator written there reaches the person exactly as one written in Cinder would.
  test('cover both component libraries and the applications that write copy', () => {
    expect(SCANNED_DIRECTORIES).toEqual(
      expect.arrayContaining([
        'components/core',
        'components/chat',
        'applications/playground',
        'applications/interborough',
        // The browser fixtures draw the copy the screenshot baselines and the design review show,
        // so a separator there is seen as the owner sees it.
        'components/examples/browser/fixture-support/src',
      ]),
    );
  });
});
