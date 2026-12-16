/**
 * Raw-native-control authoring guard for playground examples.
 *
 * Cinder's playground examples should use Cinder primitives (Button, Checkbox,
 * Select, Textarea, Input) instead of raw HTML interactive controls (<button>,
 * <input>, <select>, <textarea>). Raw controls in examples imply a usability
 * inconsistency visible to every developer who views the docs.
 *
 * This script scans every `<component>/examples/*.example.svelte` file in the Cinder, Chat and
 * Editor component directories for raw interactive native control tags and reports them, partitioned into:
 *   - allowlisted: genuinely intentional raw controls (see ALLOWLIST below)
 *   - flagged: raw controls that should be swapped for a Cinder primitive
 *   - stale: allowlist entries that no longer match any raw control in the file
 *
 * It prints the inventory and exits non-zero when a non-allowlisted raw control is found or an
 * allowlist entry is stale. The playground's `lint` script runs it.
 *
 * To exempt a control, add an ALLOWLIST entry keyed by relativePath + tagName + occurrenceIndex.
 */

import { Glob } from 'bun';
import { join } from 'node:path';

import { COMPONENT_SOURCES } from '../src/component-sources.ts';

const allComponentsRoots = COMPONENT_SOURCES.map((source) => source.componentsRoot);

// ── Types ─────────────────────────────────────────────────────────────────────

/** A detected raw native-control occurrence. */
export type RawControlOccurrence = {
  /** Relative path from the examples root (e.g. `button/basic.example.svelte`). */
  relativePath: string;
  /** 1-based line number where the tag opens. */
  lineNumber: number;
  /** 0-based column where the tag opens. */
  columnIndex: number;
  /** The tag name: `button`, `input`, `select`, or `textarea`. */
  tagName: RawControlTagName;
  /** The raw line text (trimmed). */
  lineText: string;
};

/** The four raw interactive native HTML elements we enforce against. */
export type RawControlTagName = 'button' | 'input' | 'select' | 'textarea';

/** Reported result: all occurrences split into allowlisted vs flagged. */
export type ScanResult = {
  allowlisted: RawControlOccurrence[];
  flagged: RawControlOccurrence[];
  /** Allowlist entries that did not match any occurrence in the scanned files. */
  staleAllowlistEntries: AllowlistEntry[];
};

// ── Allowlist ─────────────────────────────────────────────────────────────────

/**
 * An allowlist entry grandfathers a specific raw control that cannot use a Cinder
 * primitive. Each entry documents why the raw element is required.
 *
 * Identity is file + tagName + occurrenceIndex (0-based count of that tag in the
 * file). This is more stable than line-based identity: unrelated edits above the
 * line do not break the match. When the file is refactored and the tag is removed
 * or the occurrence order changes, the entry becomes stale and is reported — forcing
 * a fresh review.
 *
 * Note: occurrenceIndex counts only detected occurrences (i.e. in non-comment,
 * non-string-literal content) for the given tagName in the file.
 */
export type AllowlistEntry = {
  /** Relative path from examples root, forward-slash separated. */
  relativePath: string;
  /** The raw control tag name this entry covers. */
  tagName: RawControlTagName;
  /**
   * 0-based index among all detected occurrences of this tagName in this file.
   * 0 = the first <button>, 1 = the second <button>, etc.
   */
  occurrenceIndex: number;
  /**
   * Human-readable rationale for the exemption. Required so reviewers
   * understand intent at a glance rather than re-reading the example.
   */
  reason: string;
};

/**
 * Allowlisted raw controls. Each entry represents a case where a Cinder
 * primitive cannot be used — either because the snippet contract requires the
 * consumer to supply a native element that accepts forwarded attributes, or
 * because the example explicitly tests a low-level behavior that requires a
 * native element (e.g. triggerRef with bind:this).
 *
 * Be conservative: only allowlist controls that GENUINELY cannot use a Cinder
 * primitive.
 */
const ALLOWLIST: AllowlistEntry[] = [
  {
    relativePath: 'popover/transformed-ancestor.example.svelte',
    tagName: 'button',
    occurrenceIndex: 0,
    reason:
      'This fixture tests low-level `triggerRef` anchoring with bind:this={triggerElement}. The Popover component needs a raw HTMLButtonElement reference — the example intentionally exercises the ref path rather than the trigger-slot path, so a raw <button> is the correct primitive here.',
  },
  {
    relativePath: 'command-palette/search-recent-actions.example.svelte',
    tagName: 'button',
    occurrenceIndex: 0,
    reason:
      'CommandPalette requires a triggerRef (HTMLElement) for focus-return. The trigger button uses bind:this to capture the element reference for that purpose. It also applies heavy inline styles that exist to demo the styled-keyboard-shortcut pattern; until the example is rewritten with a styled Cinder Button, the raw element is intentional.',
  },
];

// ── Comment/String Stripping ───────────────────────────────────────────────────

/**
 * Strips comment and string-literal content from a Svelte/HTML source string while
 * preserving line structure so that line numbers computed against the result still
 * map to the original source. Each stripped region is replaced with whitespace
 * (one space per non-newline character), keeping all newlines in place.
 *
 * Regions stripped (in order):
 *   1. HTML/Svelte block comments: `<!-- ... -->` (multi-line safe)
 *   2. JS/TS block comments inside <script>: `/* ... *\/` (multi-line safe)
 *   3. JS/TS line comments inside <script>: `// ...` (single line)
 *   4. JS/TS string literals (single-quoted, double-quoted, template literals)
 *      inside <script> blocks — prevents `"<button>"` from being flagged.
 *
 * We only strip string literals inside `<script ... >...</script>` blocks because
 * Svelte template strings are not JS strings and their content is markup, not data.
 * A `{`<button>`}` expression in a template would be unusual and is intentionally
 * kept detectable (it would render a raw control).
 *
 * Line numbers are preserved: every newline in a stripped region is kept as-is;
 * only non-newline characters are replaced with spaces. This means:
 *   - A single-line `<!-- <button> -->` becomes `<!--               -->` (spaces).
 *   - A multi-line comment keeps the same number of lines.
 */
/**
 * Replace a character with a space, preserving newlines.
 * Used by `stripCommentsAndStrings` to blank out comment/string content while
 * keeping line structure intact so line numbers remain correct.
 */
function suppressCharacter(character: string): string {
  return character === '\n' ? '\n' : ' ';
}

/**
 * A character that legitimately terminates an opening tag name: whitespace, the
 * tag close `>`, or the self-close `/`. Empty string (end of source) also counts
 * so a trailing `<script` at EOF still matches. Used to ensure `<script` matches
 * the real element and not `<scripting>` / `<scriptlet>`.
 */
function isTagNameBoundary(value: string): boolean {
  return value === '' || value === '>' || value === '/' || /\s/.test(value);
}

export function stripCommentsAndStrings(source: string): string {
  // We do a single linear pass using a state machine rather than multiple
  // regex replacements so that overlapping / nested patterns don't interact.
  // The output buffer is built character-by-character, replacing non-newline
  // characters in suppressed regions with a space.

  type State =
    | 'template' // Svelte template content (outside <script>)
    | 'script' // Inside <script ...> ... </script>
    | 'html-comment' // Inside <!-- ... -->
    | 'block-comment' // Inside /* ... */ (script only)
    | 'line-comment' // Inside // ... \n (script only)
    | 'string-single' // Inside '...' (script only)
    | 'string-double' // Inside "..." (script only)
    | 'string-template'; // Inside `...` (script only)

  // returnState tracks which state to resume after exiting a comment.
  // html-comment can appear in both 'template' and 'script' contexts; we must
  // return to whichever one we came from, not unconditionally to 'template'.
  // block-comment and line-comment only appear in 'script', but we track the
  // same way for consistency and future safety.
  type ReturnableState = 'template' | 'script';
  let returnState: ReturnableState = 'template';

  let state: State = 'template';
  let output = '';
  let index = 0;
  const length = source.length;

  const peek = (offset: number) => source[index + offset] ?? '';
  const current = () => source[index] ?? '';

  const suppress = suppressCharacter;

  while (index < length) {
    const character = current();

    switch (state) {
      case 'template': {
        // Detect start of HTML comment <!-- (applies in template AND inside script tags' text content)
        if (character === '<' && peek(1) === '!' && peek(2) === '-' && peek(3) === '-') {
          // Enter html-comment — emit the opening <!-- suppressed.
          // Record 'template' as the state to return to when --> is found.
          returnState = 'template';
          output += suppress('<') + suppress('!') + suppress('-') + suppress('-');
          index += 4;
          state = 'html-comment';
          break;
        }
        // Detect <script (transition to script mode after the closing >)
        if (
          character === '<' &&
          peek(1) === 's' &&
          peek(2) === 'c' &&
          peek(3) === 'r' &&
          peek(4) === 'i' &&
          peek(5) === 'p' &&
          peek(6) === 't' &&
          isTagNameBoundary(peek(7))
        ) {
          // Emit the <script...> tag verbatim (we need to find the closing >)
          output += character;
          index++;
          // Scan forward until we find the closing > of the <script> open tag,
          // then switch to 'script' state.
          while (index < length && current() !== '>') {
            output += current();
            index++;
          }
          if (index < length) {
            output += current(); // emit the >
            index++;
          }
          state = 'script';
          break;
        }
        // Detect </script> — switch back to template
        if (
          character === '<' &&
          peek(1) === '/' &&
          peek(2) === 's' &&
          peek(3) === 'c' &&
          peek(4) === 'r' &&
          peek(5) === 'i' &&
          peek(6) === 'p' &&
          peek(7) === 't' &&
          peek(8) === '>'
        ) {
          output += '</script>';
          index += 9;
          state = 'template';
          break;
        }
        // Normal template character — emit verbatim
        output += character;
        index++;
        break;
      }

      case 'script': {
        // Detect <!-- comment start (can appear in script text? unlikely but safe)
        if (character === '<' && peek(1) === '!' && peek(2) === '-' && peek(3) === '-') {
          // Record 'script' as the state to return to when --> is found.
          returnState = 'script';
          output += suppress('<') + suppress('!') + suppress('-') + suppress('-');
          index += 4;
          state = 'html-comment';
          break;
        }
        // Detect </script> — switch back to template
        if (
          character === '<' &&
          peek(1) === '/' &&
          peek(2) === 's' &&
          peek(3) === 'c' &&
          peek(4) === 'r' &&
          peek(5) === 'i' &&
          peek(6) === 'p' &&
          peek(7) === 't' &&
          peek(8) === '>'
        ) {
          output += '</script>';
          index += 9;
          state = 'template';
          break;
        }
        // Detect block comment /*
        if (character === '/' && peek(1) === '*') {
          output += suppress('/') + suppress('*');
          index += 2;
          state = 'block-comment';
          break;
        }
        // Detect line comment //
        if (character === '/' && peek(1) === '/') {
          output += suppress('/') + suppress('/');
          index += 2;
          state = 'line-comment';
          break;
        }
        // Detect string literals
        if (character === "'") {
          output += suppress("'");
          index++;
          state = 'string-single';
          break;
        }
        if (character === '"') {
          output += suppress('"');
          index++;
          state = 'string-double';
          break;
        }
        if (character === '`') {
          output += suppress('`');
          index++;
          state = 'string-template';
          break;
        }
        // Normal script character — emit verbatim
        output += character;
        index++;
        break;
      }

      case 'html-comment': {
        // Looking for -->
        if (character === '-' && peek(1) === '-' && peek(2) === '>') {
          output += suppress('-') + suppress('-') + suppress('>');
          index += 3;
          // Restore the state we were in before entering this comment.
          // returnState was set to 'template' or 'script' when we entered html-comment,
          // so we correctly resume whichever context the comment appeared in.
          state = returnState;
          break;
        }
        // Suppress the character, keep newlines
        output += suppress(character);
        index++;
        break;
      }

      case 'block-comment': {
        // Looking for */
        if (character === '*' && peek(1) === '/') {
          output += suppress('*') + suppress('/');
          index += 2;
          state = 'script';
          break;
        }
        output += suppress(character);
        index++;
        break;
      }

      case 'line-comment': {
        // End at newline
        if (character === '\n') {
          output += '\n';
          index++;
          state = 'script';
          break;
        }
        output += suppress(character);
        index++;
        break;
      }

      case 'string-single': {
        if (character === '\\') {
          // Escape sequence — suppress both chars
          output += suppress(character) + suppress(peek(1));
          index += 2;
          break;
        }
        if (character === "'") {
          output += suppress("'");
          index++;
          state = 'script';
          break;
        }
        output += suppress(character);
        index++;
        break;
      }

      case 'string-double': {
        if (character === '\\') {
          output += suppress(character) + suppress(peek(1));
          index += 2;
          break;
        }
        if (character === '"') {
          output += suppress('"');
          index++;
          state = 'script';
          break;
        }
        output += suppress(character);
        index++;
        break;
      }

      case 'string-template': {
        if (character === '\\') {
          output += suppress(character) + suppress(peek(1));
          index += 2;
          break;
        }
        if (character === '`') {
          output += suppress('`');
          index++;
          state = 'script';
          break;
        }
        // Note: we do NOT descend into ${...} template expressions — this is a
        // deliberate simplification. A `<button>` inside a ${} would be suppressed
        // along with the surrounding template literal, which is acceptable: if
        // someone is building a raw button tag string in a template expression it is
        // not a rendered native control.
        output += suppress(character);
        index++;
        break;
      }
    }
  }

  return output;
}

// ── Detection ─────────────────────────────────────────────────────────────────

/**
 * The regex that identifies an opening raw native control tag.
 * Matches `<button`, `<input`, `<select`, `<textarea` at a tag boundary — i.e.
 * the tag name is followed by whitespace, `>`, or `/` (self-closing). This
 * avoids false positives on Svelte component names like `<InputField>`.
 *
 * Specifically does NOT match:
 *   - `<Button` (capital B — a Cinder component)
 *   - `<selectField` (longer identifier — not a raw <select>)
 *
 * The `g` flag is required: `detectAllRawControls` calls `.exec()` in a loop to
 * find every occurrence on a line.
 */
export const RAW_CONTROL_PATTERN = /<(button|input|select|textarea)(?=[\s\t\r\n>/]|$)/g;

/** All tag names this guard enforces. */
export const RAW_CONTROL_TAG_NAMES: RawControlTagName[] = ['button', 'input', 'select', 'textarea'];

/**
 * Returns ALL raw native-control opening tags found on a single line, each with
 * the matched tag name and 0-based column index of the `<` character.
 *
 * Returns an empty array if no raw controls are present.
 *
 * Pure — no I/O. Exported for unit tests.
 */
export function detectAllRawControls(
  line: string,
): Array<{ tagName: RawControlTagName; columnIndex: number }> {
  const results: Array<{ tagName: RawControlTagName; columnIndex: number }> = [];
  // Reset lastIndex before using the global regex.
  RAW_CONTROL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_CONTROL_PATTERN.exec(line)) !== null) {
    results.push({
      tagName: match[1] as RawControlTagName,
      columnIndex: match.index,
    });
  }
  return results;
}

/** Normalize a path to forward slashes for cross-platform stability. */
export function toPosixPath(path: string): string {
  return path.replaceAll('\\', '/');
}

// ── Allowlist Key ─────────────────────────────────────────────────────────────

/**
 * Build the allowlist lookup key: `relativePath::tagName::occurrenceIndex`.
 * This is stable across line-number drift (unrelated edits above don't break it)
 * and catches both file moves (path changes) and structural refactors (occurrence
 * count changes).
 */
export function allowlistKey(
  relativePath: string,
  tagName: RawControlTagName,
  occurrenceIndex: number,
): string {
  return `${toPosixPath(relativePath)}::${tagName}::${occurrenceIndex}`;
}

/**
 * Build a fast lookup set from the allowlist array.
 * Pure — no I/O. Exported for unit tests.
 */
export function buildAllowlistIndex(entries: AllowlistEntry[]): Set<string> {
  const index = new Set<string>();
  for (const entry of entries) {
    index.add(allowlistKey(entry.relativePath, entry.tagName, entry.occurrenceIndex));
  }
  return index;
}

// ── Scanning ──────────────────────────────────────────────────────────────────

/** Sort occurrences for stable output: alphabetical file then ascending line number. */
function sortOccurrences(items: RawControlOccurrence[]): RawControlOccurrence[] {
  return items.toSorted(
    (a, b) => a.relativePath.localeCompare(b.relativePath) || a.lineNumber - b.lineNumber,
  );
}

/**
 * Scan all `<component>/examples/*.example.svelte` files under each of `componentsRoots` for raw
 * native controls, partitioning them into allowlisted and flagged occurrences.
 *
 * A control is exempt when an ALLOWLIST entry matches its relativePath + tagName +
 * occurrenceIndex.
 *
 * Comment/string stripping is applied before scanning so that raw controls inside
 * HTML/Svelte comments, JS block/line comments, and JS string literals are not
 * reported. Line numbers in the result always refer to the ORIGINAL (unstripped)
 * source.
 *
 * After scanning, any ALLOWLIST entries that did not match any occurrence are
 * collected in `staleAllowlistEntries` — the caller should report these.
 *
 * Exported so unit tests can call it with a fixture directory.
 */
export async function scan(
  componentsRoots: string | readonly string[],
  allowlist: AllowlistEntry[] = ALLOWLIST,
): Promise<ScanResult> {
  const allowlistIndex = buildAllowlistIndex(allowlist);
  const matchedAllowlistKeys = new Set<string>();
  const allowlisted: RawControlOccurrence[] = [];
  const flagged: RawControlOccurrence[] = [];

  // Each component's examples sit in `<componentsRoot>/<component>/examples/`; the path an
  // allowlist entry and a report name stays `<component>/<file>`, whichever package owns it.
  const glob = new Glob('*/examples/*.example.svelte');
  const scannedByRoot = await Promise.all(
    [componentsRoots].flat().map(async (componentsRoot) => {
      const relativePaths: Array<{ filePath: string; posixPath: string }> = [];
      for await (const relativePath of glob.scan({ cwd: componentsRoot })) {
        const [component, , fileName] = toPosixPath(relativePath).split('/');
        relativePaths.push({
          filePath: join(componentsRoot, relativePath),
          posixPath: `${component}/${fileName}`,
        });
      }
      return relativePaths;
    }),
  );
  const scanned = scannedByRoot.flat();
  for (const { filePath, posixPath } of scanned) {
    const rawSource = await Bun.file(filePath).text();
    const strippedSource = stripCommentsAndStrings(rawSource);

    // Split BOTH sources into lines so we can reference the original text for
    // display while scanning the stripped text for detection.
    const originalLines = rawSource.split('\n');
    const strippedLines = strippedSource.split('\n');

    // Per-file occurrence counters: how many times each tagName has been detected
    // so far in this file (in document order). Used to compute occurrenceIndex.
    const occurrenceCounts: Partial<Record<RawControlTagName, number>> = {};

    for (let lineIndex = 0; lineIndex < strippedLines.length; lineIndex++) {
      const lineNumber = lineIndex + 1;
      const strippedLine = strippedLines[lineIndex] ?? '';
      const originalLine = originalLines[lineIndex] ?? '';

      const matches = detectAllRawControls(strippedLine);
      if (matches.length === 0) continue;

      for (const { tagName, columnIndex } of matches) {
        const currentIndex = occurrenceCounts[tagName] ?? 0;
        occurrenceCounts[tagName] = currentIndex + 1;

        const occurrence: RawControlOccurrence = {
          relativePath: posixPath,
          lineNumber,
          columnIndex,
          tagName,
          lineText: originalLine.trim(),
        };

        // Check the ALLOWLIST array.
        const key = allowlistKey(posixPath, tagName, currentIndex);
        if (allowlistIndex.has(key)) {
          matchedAllowlistKeys.add(key);
          allowlisted.push(occurrence);
        } else {
          flagged.push(occurrence);
        }
      }
    }
  }

  // Collect stale entries: ALLOWLIST entries that never matched any occurrence.
  const staleAllowlistEntries = allowlist.filter(
    (entry) =>
      !matchedAllowlistKeys.has(
        allowlistKey(entry.relativePath, entry.tagName, entry.occurrenceIndex),
      ),
  );

  return {
    allowlisted: sortOccurrences(allowlisted),
    flagged: sortOccurrences(flagged),
    staleAllowlistEntries,
  };
}

// ── Component sources (Chat and Editor) ───────────────────────────────────────

/**
 * Catches a bare native `<button>`, `<select>`, `<textarea>` or `<input>` in the Chat and Editor
 * component sources, the defect found in DiffReview and DiffReviewComments (Loupe audit decisions,
 * 2026-12-15). Review on 2027-03-15: it stays only if it has caught a new raw control by then.
 *
 * The sources already hold many native controls that predate the check, so each file has a ceiling
 * (`SOURCE_CEILINGS`): the count it held when the check was added. A file over its ceiling, or a
 * file with no ceiling that holds any, fails. A ceiling only shrinks; a file under its ceiling is
 * reported so the number can be tightened.
 */
export type SourceScanResult = {
  /** Raw control count per scanned file that holds any, keyed `<package>/<path under components>`. */
  counts: Map<string, number>;
  /** Files whose count is above their ceiling (or that have none). */
  overCeiling: Array<{ file: string; count: number; ceiling: number }>;
  /** Files whose count is under their ceiling, so the ceiling can come down. */
  underCeiling: Array<{ file: string; count: number; ceiling: number }>;
};

/**
 * Raw controls each Chat and Editor source file held when the check was added (hidden form inputs
 * and a few primitives among them). Lower a number when a control is replaced; never raise one.
 * Add no entry for a new file: use the Cinder component instead.
 */
const SOURCE_CEILINGS: Readonly<Record<string, number>> = {
  'chat/chat-conversation-list/chat-conversation-list.svelte': 1,
  'chat/chat-navigation-rail/chat-navigation-rail.svelte': 1,
  'chat/chat/artifact/artifact-panel.svelte': 1,
  'chat/chat/container/chat-history-trigger.svelte': 1,
  'chat/chat/container/chat-jump-controls.svelte': 2,
  'chat/chat/container/chat-search-bar.svelte': 4,
  'chat/chat/container/chat.svelte': 1,
  'chat/chat/input/chat-attachment-preview.svelte': 1,
  'chat/chat/input/chat-input.svelte': 4,
  'chat/chat/message/chat-message.svelte': 7,
  'chat/chat/message/image-lightbox.svelte': 3,
  'chat/chat/message/message-attachments.svelte': 1,
  'chat/chat/message/parts/note-part.svelte': 1,
  'chat/chat/message/parts/suggestion-part.svelte': 1,
  'chat/chat/message/tool-call-timeline.svelte': 2,
  'editor/diff-review/diff-review-file-list.svelte': 1,
  'editor/diff-review/diff-review.svelte': 1,
  'editor/diff-viewer/diff-line.svelte': 6,
  'editor/diff-viewer/front-matter-header.svelte': 1,
  'editor/markdown-editor/editor-toolbar/link-popover.svelte': 1,
  'editor/markdown-editor/editor-toolbar/toolbar-button.svelte': 1,
  'editor/review-editor/comment-composer.svelte': 1,
  'editor/review-editor/comment-list.svelte': 3,
  'editor/review-editor/comment-sidebar.svelte': 3,
  'editor/review-editor/front-matter-fields.svelte': 1,
  'editor/review-editor/review-editor-impl.svelte': 6,
  'editor/review-editor/thread-popover.svelte': 1,
};

/** A source file that is a test fixture or a playground example, not shipped component markup. */
function isSourceFixture(posixPath: string): boolean {
  return /(?:^|\/)(?:examples|test)\/|fixture\.svelte$|-fixture\.svelte$|\.test-fixture\.svelte$/.test(
    posixPath,
  );
}

/**
 * Blank every `<script>` block, `<style>` block and HTML comment, keeping line breaks, so only
 * markup is scanned. A component source's scripts hold regular expressions and apostrophes that
 * the string-aware stripper above misreads, and a script renders no native control.
 */
function blankNonMarkup(source: string): string {
  const blank = (match: string): string => match.replaceAll(/[^\n]/g, ' ');
  return source.replaceAll(
    /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g,
    blank,
  );
}

/**
 * Count raw native controls in every shipped `.svelte` file under each `{ name, root }`, and
 * compare each file's count with its ceiling. Exported for unit tests.
 */
export async function scanSources(
  roots: ReadonlyArray<{ name: string; root: string }>,
  ceilings: Readonly<Record<string, number>> = SOURCE_CEILINGS,
): Promise<SourceScanResult> {
  const counts = new Map<string, number>();
  const glob = new Glob('**/*.svelte');
  for (const { name, root } of roots) {
    for await (const relativePath of glob.scan({ cwd: root })) {
      const posixPath = toPosixPath(relativePath);
      if (isSourceFixture(posixPath)) continue;
      const source = blankNonMarkup(await Bun.file(join(root, relativePath)).text());
      const count = source
        .split('\n')
        .reduce((sum, line) => sum + detectAllRawControls(line).length, 0);
      if (count > 0) counts.set(`${name}/${posixPath}`, count);
    }
  }
  const overCeiling: SourceScanResult['overCeiling'] = [];
  const underCeiling: SourceScanResult['underCeiling'] = [];
  for (const [file, count] of counts) {
    const ceiling = Object.hasOwn(ceilings, file) ? (ceilings[file] ?? 0) : 0;
    if (count > ceiling) overCeiling.push({ file, count, ceiling });
    else if (count < ceiling) underCeiling.push({ file, count, ceiling });
  }
  for (const [file, ceiling] of Object.entries(ceilings)) {
    if (!counts.has(file)) underCeiling.push({ file, count: 0, ceiling });
  }
  return {
    counts,
    overCeiling: overCeiling.toSorted((a, b) => a.file.localeCompare(b.file)),
    underCeiling: underCeiling.toSorted((a, b) => a.file.localeCompare(b.file)),
  };
}

/** The Chat and Editor component source directories this check covers. */
const sourceRoots = COMPONENT_SOURCES.filter((source) => source.id !== 'cinder').map((source) => ({
  name: source.id,
  root: join(source.packageRoot, 'src', 'lib', 'components'),
}));

// ── Rendering ─────────────────────────────────────────────────────────────────

/**
 * Render an occurrence list as indented text lines.
 */
function renderOccurrenceList(occurrences: RawControlOccurrence[]): string {
  return occurrences
    .map(
      (occurrence) =>
        `    ${occurrence.relativePath}:${occurrence.lineNumber}  <${occurrence.tagName}>  ${occurrence.lineText}`,
    )
    .join('\n');
}

/**
 * Render the full audit report as a string.
 * Pure — no I/O. Exported for unit tests.
 */
export function renderReport(result: ScanResult): string {
  const total = result.allowlisted.length + result.flagged.length;
  let report = `check-raw-native-controls — raw native control inventory\n`;
  report += `  Total raw controls found: ${total} (${result.flagged.length} flagged, ${result.allowlisted.length} allowlisted)\n\n`;

  if (result.flagged.length > 0) {
    report += `  Flagged (should use a Cinder primitive): ${result.flagged.length}\n`;
    report += renderOccurrenceList(result.flagged);
    report += '\n\n';
  } else {
    report += `  Flagged: none — all raw controls are allowlisted or absent.\n\n`;
  }

  if (result.allowlisted.length > 0) {
    report += `  Allowlisted (intentional — documented in ALLOWLIST): ${result.allowlisted.length}\n`;
    report += renderOccurrenceList(result.allowlisted);
    report += '\n';
  }

  if (result.staleAllowlistEntries.length > 0) {
    report += `\n  Stale allowlist entries (no longer match any raw control): ${result.staleAllowlistEntries.length}\n`;
    for (const entry of result.staleAllowlistEntries) {
      report += `    ${entry.relativePath}  <${entry.tagName}>  occurrence #${entry.occurrenceIndex}  — ${entry.reason}\n`;
    }
  }

  return report;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const result = await scan(allComponentsRoots);

  process.stdout.write(renderReport(result));

  // Exit non-zero if any flagged (non-allowlisted) raw controls remain, or if any stale
  // allowlist entries are present.
  const failures: string[] = [];

  if (result.flagged.length > 0) {
    failures.push(
      `  ${result.flagged.length} non-allowlisted raw native control${result.flagged.length === 1 ? '' : 's'} found.\n` +
        `  Replace each with the Cinder equivalent (Button, Checkbox, Select, Textarea, Input),\n` +
        `  or add an ALLOWLIST entry in scripts/check-raw-native-controls.ts.`,
    );
  }

  if (result.staleAllowlistEntries.length > 0) {
    failures.push(
      `  ${result.staleAllowlistEntries.length} stale allowlist entr${result.staleAllowlistEntries.length === 1 ? 'y' : 'ies'} — remove from ALLOWLIST in scripts/check-raw-native-controls.ts.`,
    );
  }

  const sourceResult = await scanSources(sourceRoots);
  if (sourceResult.overCeiling.length > 0) {
    failures.push(
      `  Raw native controls over their ceiling in Chat or Editor sources (use the Cinder Button, Input, Select or Textarea):\n` +
        sourceResult.overCeiling
          .map((item) => `    ${item.file}: ${item.count} found, ${item.ceiling} allowed`)
          .join('\n'),
    );
  }
  for (const item of sourceResult.underCeiling) {
    process.stdout.write(
      `  Lower the SOURCE_CEILINGS entry for ${item.file}: ${item.count} found, ${item.ceiling} allowed.\n`,
    );
  }

  if (failures.length > 0) {
    process.stderr.write(`check-raw-native-controls: failures:\n${failures.join('\n')}\n`);
    process.exit(1);
  }

  process.stdout.write(`  check-raw-native-controls: no non-allowlisted raw controls. OK.\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-raw-native-controls failed:', error);
    process.exit(1);
  });
}
