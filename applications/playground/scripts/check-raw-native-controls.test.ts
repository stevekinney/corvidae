import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { COMPONENT_SOURCES } from '../src/component-sources.ts';
import {
  allowlistKey,
  buildAllowlistIndex,
  detectAllRawControls,
  RAW_CONTROL_TAG_NAMES,
  renderReport,
  scan,
  scanSources,
  stripCommentsAndStrings,
  toPosixPath,
  type AllowlistEntry,
  type RawControlOccurrence,
  type ScanResult,
} from './check-raw-native-controls.ts';

// Every package that owns playground examples keeps them beside each component.
const componentsRoots = COMPONENT_SOURCES.flatMap((source) => source.componentRoots());

// ── stripCommentsAndStrings ───────────────────────────────────────────────────

describe('stripCommentsAndStrings — comment and string removal', () => {
  test('strips a single-line HTML comment containing a raw control tag', () => {
    const source = '<!-- <button> -->';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<button>');
    // Line count must be preserved (no newlines here).
    expect(stripped.split('\n').length).toBe(1);
  });

  test('strips a multi-line HTML comment containing a raw control tag', () => {
    const source = '<!--\n  <button>\n-->';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<button>');
    // Three lines in, three lines out.
    expect(stripped.split('\n').length).toBe(3);
  });

  test('preserves line count after stripping multi-line HTML comment', () => {
    const source = 'line1\n<!-- \n<button>\n -->\nline5';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
    expect(stripped).not.toContain('<button>');
  });

  test('strips a JS block comment containing a raw control tag (inside script)', () => {
    const source = '<script lang="ts">\n/* <button> */\nconst x = 1;\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<button>');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('strips a multi-line JS block comment containing a raw control tag', () => {
    const source = '<script lang="ts">\n/*\n  <textarea>\n*/\nconst x = 1;\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<textarea>');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('strips a JS line comment containing a raw control tag', () => {
    const source = '<script lang="ts">\n// <input type="text">\nconst x = 1;\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<input');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('strips a single-quoted string literal containing a raw control tag', () => {
    const source = '<script lang="ts">\nconst tag = \'<button>\';\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<button>');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('strips a double-quoted string literal containing a raw control tag', () => {
    const source = '<script lang="ts">\nconst tag = "<input>";\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<input>');
  });

  test('strips a template literal containing a raw control tag', () => {
    const source = '<script lang="ts">\nconst tag = `<select>`;\n</script>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<select>');
  });

  test('does NOT strip a real raw control in template content', () => {
    const source = '<div>\n  <button type="button">Click</button>\n</div>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).toContain('<button');
  });

  test('does NOT strip a raw control in a Svelte template outside any comment', () => {
    const source = '<script lang="ts">\nlet x = 1;\n</script>\n<button>OK</button>';
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).toContain('<button>');
  });

  test('an element whose name starts with "script" does NOT enter script state', () => {
    // `<scripting>` shares the first 7 characters with `<script` but is not the
    // script element. Without a tag-name boundary check it would wrongly switch
    // to script state and start stripping its following template content (e.g. a
    // string literal). Here the real <button> after it must survive.
    const source = '<scripting>\n  const s = "<select>";\n</scripting>\n<button>OK</button>';
    const stripped = stripCommentsAndStrings(source);
    // Still in template state, so the JS-string `<select>` is NOT stripped...
    expect(stripped).toContain('<select>');
    // ...and the real <button> is preserved.
    expect(stripped).toContain('<button>');
  });

  test('html-comment inside <script> returns to script state — block comment after it is still stripped', () => {
    // If the html-comment exit incorrectly resets to 'template', the /* block comment */
    // that follows would NOT be stripped (template state does not handle /* */), and
    // <button> inside the block comment would survive into the stripped output.
    const source = [
      '<script lang="ts">',
      '<!-- html-like sequence inside script -->',
      '/* <button> inside block comment after html-comment */',
      'const x = 1;',
      '</script>',
    ].join('\n');
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<button>');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('html-comment inside <script> returns to script state — line comment after it is still stripped', () => {
    // Same test but with a // line comment after the html-comment sequence.
    const source = [
      '<script lang="ts">',
      '<!-- sequence inside script -->',
      '// <input type="text"> inside line comment',
      'const x = 1;',
      '</script>',
    ].join('\n');
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<input');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('html-comment inside <script> returns to script state — raw control after it is NOT misclassified', () => {
    // A real <button> in the template AFTER the script block must still be detected.
    // This ensures the state machine correctly handles both a script-internal html-comment
    // and subsequent template content.
    const source = [
      '<script lang="ts">',
      '<!-- comment-like sequence inside script -->',
      'const x = 1;',
      '</script>',
      '<button type="button">Click</button>',
    ].join('\n');
    const stripped = stripCommentsAndStrings(source);
    // The real template <button> must survive stripping.
    expect(stripped).toContain('<button');
  });

  test('block comment inside <script> returns to script state — subsequent code is not suppressed', () => {
    // Ensures block-comment exit (which already hardcoded 'script') leaves subsequent
    // script content visible so a raw tag in a string literal after the comment is stripped.
    const source = [
      '<script lang="ts">',
      "/* comment */ const tag = '<select>';",
      '</script>',
    ].join('\n');
    const stripped = stripCommentsAndStrings(source);
    expect(stripped).not.toContain('<select>');
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
  });

  test('preserves exact line count for a realistic Svelte file with mixed content', () => {
    const source = [
      '<script lang="ts">',
      '  // This is a comment with <button> inside',
      '  /* block comment <input> */',
      "  const label = '<select>';",
      '</script>',
      '<!-- <textarea> in HTML comment -->',
      '<button>Real button</button>',
    ].join('\n');
    const stripped = stripCommentsAndStrings(source);
    expect(stripped.split('\n').length).toBe(source.split('\n').length);
    // Real button must survive; commented/string ones must not.
    const lines = stripped.split('\n');
    expect(lines[6]).toContain('<button>');
    // Commented/string occurrences must be gone from their respective lines.
    expect(lines[1]).not.toContain('<button>');
    expect(lines[2]).not.toContain('<input>');
    expect(lines[3]).not.toContain('<select>');
    expect(lines[5]).not.toContain('<textarea>');
  });
});

// ── detectAllRawControls ───────────────────────────────────────────────────────

describe('detectAllRawControls — all matches per line', () => {
  test('returns an empty array for a line with no raw controls', () => {
    expect(detectAllRawControls('<div class="x">')).toEqual([]);
    expect(detectAllRawControls('')).toEqual([]);
    expect(detectAllRawControls('The button should be pressed.')).toEqual([]);
  });

  test('detects each of the four raw control tags', () => {
    for (const tagName of RAW_CONTROL_TAG_NAMES) {
      expect(detectAllRawControls(`<${tagName} rows={4}>`)).toEqual([{ tagName, columnIndex: 0 }]);
    }
  });

  test('detects an opening tag that continues on the next line', () => {
    // The scanner sees one line at a time; the opening line ends after the tag name.
    expect(detectAllRawControls('        <button')).toEqual([
      { tagName: 'button', columnIndex: 8 },
    ]);
  });

  test('does NOT match a longer element name that starts with a control name', () => {
    expect(detectAllRawControls('<selectField>')).toEqual([]);
    expect(detectAllRawControls('<inputGroup>')).toEqual([]);
    expect(detectAllRawControls('<ButtonGroup>')).toEqual([]);
  });

  test('returns a single match for a line with one raw control', () => {
    const matches = detectAllRawControls('<button type="button">Click</button>');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.tagName).toBe('button');
    expect(matches[0]?.columnIndex).toBe(0);
  });

  test('returns ALL matches for two raw controls on the same line', () => {
    const matches = detectAllRawControls('<button /><input />');
    expect(matches).toHaveLength(2);
    expect(matches[0]?.tagName).toBe('button');
    expect(matches[1]?.tagName).toBe('input');
  });

  test('returns ALL matches for three raw controls on the same line', () => {
    const matches = detectAllRawControls('<button /><input /><select>');
    expect(matches).toHaveLength(3);
    expect(matches[0]?.tagName).toBe('button');
    expect(matches[1]?.tagName).toBe('input');
    expect(matches[2]?.tagName).toBe('select');
  });

  test('reports correct columnIndex for each match', () => {
    // '  <button />' — button starts at col 2
    const matches = detectAllRawControls('  <button />');
    expect(matches[0]?.columnIndex).toBe(2);
  });

  test('reports correct columnIndex for the second match on a line', () => {
    // '<button /><input />' — input starts at col 10
    const matches = detectAllRawControls('<button /><input />');
    expect(matches[1]?.columnIndex).toBe(10);
  });

  test('does NOT return Cinder <Button> (uppercase) as a match', () => {
    const matches = detectAllRawControls('<Button /><input />');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.tagName).toBe('input');
  });

  test('calling detectAllRawControls twice gives the same result (no global-regex state leak)', () => {
    const line = '<button /><input />';
    const first = detectAllRawControls(line);
    const second = detectAllRawControls(line);
    expect(first).toEqual(second);
  });
});

// ── toPosixPath ────────────────────────────────────────────────────────────────

describe('toPosixPath — OS-independent path keys', () => {
  test('converts backslashes to forward slashes (Windows scan paths)', () => {
    expect(toPosixPath('button\\basic.example.svelte')).toBe('button/basic.example.svelte');
  });

  test('leaves POSIX paths unchanged', () => {
    expect(toPosixPath('button/basic.example.svelte')).toBe('button/basic.example.svelte');
  });
});

// ── allowlistKey ───────────────────────────────────────────────────────────────

describe('allowlistKey — key format', () => {
  test('builds a stable file::tagName::occurrenceIndex key', () => {
    expect(allowlistKey('navigation-bar/basic.example.svelte', 'button', 0)).toBe(
      'navigation-bar/basic.example.svelte::button::0',
    );
  });

  test('differentiates the first and second occurrence of the same tag', () => {
    const key0 = allowlistKey('foo/bar.example.svelte', 'input', 0);
    const key1 = allowlistKey('foo/bar.example.svelte', 'input', 1);
    expect(key0).not.toBe(key1);
  });

  test('differentiates two different tag names at occurrence 0', () => {
    const keyButton = allowlistKey('foo/bar.example.svelte', 'button', 0);
    const keyInput = allowlistKey('foo/bar.example.svelte', 'input', 0);
    expect(keyButton).not.toBe(keyInput);
  });

  test('normalizes backslashes in the path component', () => {
    expect(allowlistKey('navigation-bar\\basic.example.svelte', 'button', 0)).toBe(
      'navigation-bar/basic.example.svelte::button::0',
    );
  });
});

// ── buildAllowlistIndex ────────────────────────────────────────────────────────

describe('buildAllowlistIndex — fast lookup set', () => {
  const entries: AllowlistEntry[] = [
    {
      relativePath: 'navigation-bar/basic.example.svelte',
      tagName: 'button',
      occurrenceIndex: 0,
      reason: 'receives forwarded attrs from NavigationBar menuToggle snippet',
    },
    {
      relativePath: 'popover/transformed-ancestor.example.svelte',
      tagName: 'button',
      occurrenceIndex: 0,
      reason: 'uses bind:this for triggerRef — requires a native HTMLButtonElement',
    },
  ];

  test('contains an entry for each allowlisted file+tag+index', () => {
    const index = buildAllowlistIndex(entries);
    expect(index.has('navigation-bar/basic.example.svelte::button::0')).toBe(true);
    expect(index.has('popover/transformed-ancestor.example.svelte::button::0')).toBe(true);
  });

  test('does not contain a key for a different occurrenceIndex', () => {
    const index = buildAllowlistIndex(entries);
    expect(index.has('navigation-bar/basic.example.svelte::button::1')).toBe(false);
  });

  test('does not contain a key for a different tagName', () => {
    const index = buildAllowlistIndex(entries);
    expect(index.has('navigation-bar/basic.example.svelte::input::0')).toBe(false);
  });

  test('does not contain a key for an entirely different file', () => {
    const index = buildAllowlistIndex(entries);
    expect(index.has('button/basic.example.svelte::button::0')).toBe(false);
  });

  test('empty allowlist produces an empty set', () => {
    expect(buildAllowlistIndex([])).toEqual(new Set());
  });
});

// ── Enforcement gate (live scan of the real examples) ───────────────────────────
//
// This is the invariant the playground's `lint` script enforces by running
// `scripts/check-raw-native-controls.ts`. Keeping it as a unit test too means a
// newly-added raw control in an example fails the normal test suite, with a clear
// pointer to the offending file.

describe('enforcement — real examples have no un-allowlisted raw controls', () => {
  // Scan the examples directory once and assert against the cached result in
  // both tests — the scan reads and parses every example file, so running it
  // per-test would duplicate that work.
  let resultPromise: Promise<ScanResult>;
  beforeAll(() => {
    resultPromise = scan(componentsRoots);
  });

  test('scan of every component example directory reports zero flagged controls', async () => {
    const result = await resultPromise;
    expect(
      result.flagged.map((occurrence) => `${occurrence.relativePath}:${occurrence.lineNumber}`),
    ).toEqual([]);
  });

  test('the checked-in ALLOWLIST has no stale entries', async () => {
    const result = await resultPromise;
    expect(
      result.staleAllowlistEntries.map(
        (entry) => `${entry.relativePath}#${entry.tagName}[${entry.occurrenceIndex}]`,
      ),
    ).toEqual([]);
  });
});

// ── renderReport ───────────────────────────────────────────────────────────────

describe('renderReport — human-readable output', () => {
  const makeOccurrence = (overrides: Partial<RawControlOccurrence> = {}): RawControlOccurrence => ({
    relativePath: 'button/basic.example.svelte',
    lineNumber: 12,
    columnIndex: 0,
    tagName: 'button',
    lineText: '<button type="button">Click</button>',
    ...overrides,
  });

  const makeResult = (overrides: Partial<ScanResult> = {}): ScanResult => ({
    allowlisted: [],
    flagged: [],
    staleAllowlistEntries: [],
    ...overrides,
  });

  test('includes the total count in the header', () => {
    const result = makeResult({
      allowlisted: [makeOccurrence()],
      flagged: [makeOccurrence({ relativePath: 'inline/basic.example.svelte', lineNumber: 11 })],
    });
    const report = renderReport(result);
    expect(report).toContain('Total raw controls found: 2');
    expect(report).toContain('1 flagged');
    expect(report).toContain('1 allowlisted');
  });

  test('reports zero flagged when all controls are allowlisted', () => {
    const result = makeResult({ allowlisted: [makeOccurrence()] });
    const report = renderReport(result);
    expect(report).toContain('Flagged: none');
  });

  test('includes relative path and line number for flagged items', () => {
    const result = makeResult({
      flagged: [makeOccurrence({ relativePath: 'inline/basic.example.svelte', lineNumber: 11 })],
    });
    const report = renderReport(result);
    expect(report).toContain('inline/basic.example.svelte:11');
  });

  test('includes <tagName> in the rendered line', () => {
    const result = makeResult({ flagged: [makeOccurrence({ tagName: 'input' })] });
    const report = renderReport(result);
    expect(report).toContain('<input>');
  });

  test('reports stale allowlist entries when present', () => {
    const staleEntry: AllowlistEntry = {
      relativePath: 'button/basic.example.svelte',
      tagName: 'button',
      occurrenceIndex: 5,
      reason: 'old entry that no longer matches',
    };
    const result = makeResult({ staleAllowlistEntries: [staleEntry] });
    const report = renderReport(result);
    expect(report).toContain('Stale allowlist entries');
    expect(report).toContain('button/basic.example.svelte');
    expect(report).toContain('old entry that no longer matches');
  });

  test('does NOT include stale section when there are no stale entries', () => {
    const result = makeResult();
    const report = renderReport(result);
    expect(report).not.toContain('Stale allowlist entries');
  });
});

// ── scan — fixture directories ─────────────────────────────────────────────────

describe('scan — partitioning against a fixture directory', () => {
  const entry = (
    relativePath: string,
    tagName: AllowlistEntry['tagName'],
    occurrenceIndex: number,
  ): AllowlistEntry => ({ relativePath, tagName, occurrenceIndex, reason: 'fixture entry' });

  const located = (occurrences: RawControlOccurrence[]) =>
    occurrences.map(
      (occurrence) => `${occurrence.relativePath}:${occurrence.lineNumber}:${occurrence.tagName}`,
    );

  async function scanFixture(
    files: Record<string, string>,
    allowlist: AllowlistEntry[],
  ): Promise<ScanResult> {
    const directory = await mkdtemp(join(tmpdir(), 'raw-native-guard-'));
    try {
      // A fixture key is `<component>/<file>`; the file sits in the component's `examples/`.
      for (const [relativePath, contents] of Object.entries(files)) {
        const [component, fileName] = relativePath.split('/');
        await Bun.write(join(directory, component!, 'examples', fileName!), contents);
      }
      return await scan(directory, allowlist);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const files = {
    'zebra/basic.example.svelte': '<div>\n  <select></select>\n</div>',
    'alpha/basic.example.svelte': [
      '<script lang="ts">',
      "  const label = '<textarea>';",
      '</script>',
      '<!-- <button> in a comment -->',
      '<button>First</button> <input />',
      '<button>Second</button>',
    ].join('\n'),
    'alpha/notes.svelte': '<button>Not an example file</button>',
  };

  test('with an empty allowlist every real control is flagged, sorted by path then line', async () => {
    const result = await scanFixture(files, []);
    expect(result.allowlisted).toEqual([]);
    expect(located(result.flagged)).toEqual([
      'alpha/basic.example.svelte:5:button',
      'alpha/basic.example.svelte:5:input',
      'alpha/basic.example.svelte:6:button',
      'zebra/basic.example.svelte:2:select',
    ]);
    expect(result.flagged[1]).toMatchObject({
      columnIndex: 23,
      lineText: files['alpha/basic.example.svelte'].split('\n')[4],
    });
  });

  test('an entry exempts only its own tag and occurrence', async () => {
    const result = await scanFixture(files, [entry('alpha/basic.example.svelte', 'button', 1)]);
    expect(located(result.allowlisted)).toEqual(['alpha/basic.example.svelte:6:button']);
    expect(located(result.flagged)).toEqual([
      'alpha/basic.example.svelte:5:button',
      'alpha/basic.example.svelte:5:input',
      'zebra/basic.example.svelte:2:select',
    ]);
    expect(result.staleAllowlistEntries).toEqual([]);
  });

  test('an entry that matches no occurrence is reported as stale', async () => {
    const wrongTag = entry('zebra/basic.example.svelte', 'input', 0);
    const wrongIndex = entry('alpha/basic.example.svelte', 'button', 99);
    const result = await scanFixture(files, [wrongTag, wrongIndex]);
    expect(result.allowlisted).toEqual([]);
    expect(result.staleAllowlistEntries).toEqual([wrongTag, wrongIndex]);
  });
});

// ── scanSources: Chat and Editor component sources ───────────────────────────

describe('scanSources — raw controls in shipped component markup', () => {
  async function withSources<T>(
    files: Record<string, string>,
    run: (root: string) => Promise<T>,
  ): Promise<T> {
    const directory = await mkdtemp(join(tmpdir(), 'raw-native-sources-'));
    try {
      for (const [relativePath, contents] of Object.entries(files)) {
        await Bun.write(join(directory, relativePath), contents);
      }
      return await run(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const files = {
    'card/card.svelte': [
      '<script lang="ts">',
      "  const apostrophe = /'/; const markup = '<button>';",
      '</script>',
      '<!-- <select></select> -->',
      '<button type="button">Raw</button>',
      '<textarea></textarea>',
    ].join('\n'),
    'card/card.fixture.svelte': '<button>fixture</button>',
    'card/examples/basic.example.svelte': '<button>example</button>',
    'card/clean.svelte': '<Button>Cinder</Button>',
  };

  test('counts markup controls only, past script strings, comments, fixtures and examples', async () => {
    const result = await withSources(files, (root) =>
      scanSources([{ name: 'chat', root }], { 'chat/card/card.svelte': 2 }),
    );
    expect([...result.counts]).toEqual([['chat/card/card.svelte', 2]]);
    expect(result.overCeiling).toEqual([]);
    expect(result.underCeiling).toEqual([]);
  });

  test('a file over its ceiling, or a new file with none, fails', async () => {
    const over = await withSources(files, (root) =>
      scanSources([{ name: 'chat', root }], { 'chat/card/card.svelte': 1 }),
    );
    expect(over.overCeiling).toEqual([{ file: 'chat/card/card.svelte', count: 2, ceiling: 1 }]);
    const unlisted = await withSources(files, (root) => scanSources([{ name: 'chat', root }], {}));
    expect(unlisted.overCeiling).toEqual([{ file: 'chat/card/card.svelte', count: 2, ceiling: 0 }]);
  });

  test('a ceiling above the count, or for a file with none, is reported as lowerable', async () => {
    const result = await withSources(files, (root) =>
      scanSources([{ name: 'chat', root }], {
        'chat/card/card.svelte': 5,
        'chat/card/gone.svelte': 1,
      }),
    );
    expect(result.overCeiling).toEqual([]);
    expect(result.underCeiling).toEqual([
      { file: 'chat/card/card.svelte', count: 2, ceiling: 5 },
      { file: 'chat/card/gone.svelte', count: 0, ceiling: 1 },
    ]);
  });
});
