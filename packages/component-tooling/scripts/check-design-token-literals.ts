/**
 * Design-token literal bypass guard for Cinder component styles.
 *
 * Backs the themeability policy: a consumer overrides a documented set of design
 * tokens and the whole library follows. That contract breaks when component CSS
 * hard-codes values that already have Cinder tokens. This script detects four
 * classes of bypass:
 *
 *   1. Transition/animation timing literals in `transition:` or `animation:`
 *      property values. The literal set is DERIVED from the `duration` tokens the
 *      corpus declares, in both their `ms` and `s` spellings, so retuning a
 *      duration re-points this guard automatically. These should use
 *      `var(--cinder-duration-*)` tokens.
 *
 *   2. Font-weight literals, derived from the `fontWeight` tokens the corpus
 *      declares, which should use the matching `var(--cinder-font-*)` token.
 *
 *   3. Raw focus/selection ring widths — `outline: 2px`, `box-shadow: 0 0 0 2px`,
 *      or `box-shadow: 0 0 0 4px` in focus-visible and selection contexts — which
 *      should use `var(--cinder-ring-width)` with `calc()` where needed.
 *
 *   4. Raw border widths: a `1px` (or `0.0625rem`) in a `border*`, `outline` or
 *      edge `box-shadow` declaration, which should be `var(--cinder-border-width)`
 *      so a theme that thickens edges reaches every component. `outline-offset`
 *      is a gap, not a width, so it is out of scope. A declaration whose value
 *      names a system colour (`CanvasText`, `Highlight`, `ButtonText`, ...) is a
 *      forced-colors override and is exempt, matching the ring policy above. An
 *      edge `box-shadow` is a comma segment with zero blur and a 1px offset or
 *      spread; a soft drop shadow such as `0 1px 2px` is elevation, not an edge,
 *      and is left alone. This class catches a hand-written 1px edge in new CSS;
 *      review it on 2027-03-15 and keep it only if it has caught one by then.
 *
 * Scope: component `.css` sidecars AND `<style>` blocks of `.svelte` files under
 * `src/components`, plus `src/styles/utilities.css` and `src/styles/components`. Foundation/token files and test files are excluded.
 *
 * Two modes:
 *   - default: print the per-file inventory grouped by violation class. Exits 0.
 *   - `--strict`: exit non-zero when any violation is found (no baseline — this is
 *     a zero-tolerance gate for newly introduced literals, not a burn-down).
 *
 * Run via `bun run --filter=@lostgradient/cinder tokens:literals` (report) or
 * `tokens:literals --strict` (gate; wired into `lint`).
 * Root lint also runs `--browser-fixtures --strict` to catch new raw colors and
 * dimensions in browser fixture CSS and Svelte styles.
 */

import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkBrowserFixtureLiterals } from './check-browser-fixture-token-literals.ts';
import { cinderSourceRoots, componentsDirectoriesOf } from './lib/component-families.ts';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const componentsRoot = resolve(scriptDirectory, '../../../components/core');
const tokensRoot = resolve(scriptDirectory, '../../../components/tokens');
/** The foundation workspace's `src/styles`: the shared surface partials and utility classes (COR-2084). */
const stylesSource = join(resolve(componentsRoot, '..', 'foundation'), 'src', 'styles');
/**
 * Cinder's `src/components`, the foundation workspace's (the shared components moved there,
 * COR-2084) and each Cinder family's.
 */
function cinderComponentSources(): string[] {
  return componentsDirectoriesOf(cinderSourceRoots(componentsRoot));
}

// ── Matchers ─────────────────────────────────────────────────────────────────

/**
 * Timing literals in transition/animation values.
 * Matches lines where a raw duration literal appears in a CSS transition or
 * animation declaration. The pattern is intentionally conservative to avoid
 * false positives from:
 *   - Comments (stripped before matching via stripCssComments)
 *   - Token fallbacks: `var(--cinder-duration-fast, 150ms)` is correct usage
 *     where the literal is a valid CSS fallback for environments without the token.
 *     The scan strips `var(…)` call sites before matching, so fallback values are
 *     not counted as raw literals.
 */
/** One field of an already-narrowed object, without asserting a shape over it. */
function readField(source: object, field: string): unknown {
  return Object.hasOwn(source, field)
    ? (Object.getOwnPropertyDescriptor(source, field)?.value as unknown)
    : undefined;
}

/** A token's `cssProperty` from the Cinder vendor extension, when it has one. */
function readCinderCssProperty(token: object): string | undefined {
  const extensions = readField(token, '$extensions');
  if (typeof extensions !== 'object' || extensions === null) return undefined;
  const cinder = readField(extensions, 'com.lostgradient.cinder');
  if (typeof cinder !== 'object' || cinder === null) return undefined;
  const cssProperty = readField(cinder, 'cssProperty');
  return typeof cssProperty === 'string' ? cssProperty : undefined;
}

/**
 * Every token in the resolved light context, narrowed to the two fields the
 * literal patterns are derived from. Light is used because durations and font
 * weights do not vary by theme; a token that ever did would need both arms.
 */
function readTypedTokens(): ReadonlyArray<{
  type: string;
  value: unknown;
  cssProperty: string | undefined;
}> {
  const parsed: unknown = JSON.parse(
    readFileSync(join(tokensRoot, 'src', 'tokens', 'resolved', 'light.json'), 'utf8'),
  );
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('resolved/light.json is not a JSON object');
  }
  const tokens: Array<{ type: string; value: unknown; cssProperty: string | undefined }> = [];
  for (const entry of Object.values(parsed)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const type = readField(entry, '$type');
    if (typeof type !== 'string') continue;
    tokens.push({
      type,
      value: readField(entry, '$value'),
      cssProperty: readCinderCssProperty(entry),
    });
  }
  return tokens;
}

const typedTokens = readTypedTokens();

/**
 * The CSS literal forms of every duration token, both `ms` and `s` spellings.
 *
 * Derived from the corpus rather than hand-listed. The hand-written list this
 * replaces had gone stale: it flagged `0.15s`, `150ms`, `0.6s`, `0.1s`, and
 * `0.8s`, none of which correspond to any current token, while the real values
 * (120ms, 200ms, 280ms, 400ms, 750ms, 1.4s, 1.6s) went unguarded. Deriving them
 * means retuning a duration re-points the guard automatically instead of
 * quietly leaving it checking for the previous values.
 *
 * `0` is excluded: a bare `0` in a transition is not a token bypass.
 */
export function durationLiterals(): readonly string[] {
  const literals = new Set<string>();
  for (const token of typedTokens) {
    if (token.type !== 'duration') continue;
    if (typeof token.value !== 'object' || token.value === null) continue;
    const amount = readField(token.value, 'value');
    const unit = readField(token.value, 'unit');
    if (typeof amount !== 'number' || typeof unit !== 'string') continue;
    const milliseconds = unit === 's' ? amount * 1000 : amount;
    if (milliseconds === 0) continue;
    literals.add(`${formatNumber(milliseconds)}ms`);
    literals.add(`${formatNumber(milliseconds / 1000)}s`);
  }
  return [...literals].toSorted();
}

/**
 * Font-weight values that have a token, paired with the custom property to use
 * instead.
 *
 * The pairing matters as much as the matcher. When the guard covered only 500
 * and 600 it could name `--cinder-font-medium` / `--cinder-font-semibold`
 * unconditionally; now that it covers every `fontWeight` token, telling someone
 * who wrote `font-weight: 400` to use `--cinder-font-medium` would change
 * normal text to medium. Diagnostics are derived from the same source as the
 * matcher so the advice cannot drift from what is enforced.
 *
 * Only the general `--cinder-font-*` tokens count. A role's own weight, such as
 * `--cinder-reading-code-font-weight`, has the same value but means that role alone.
 */
export function fontWeightTokens(): ReadonlyMap<string, string> {
  const byValue = new Map<string, string>();
  for (const token of typedTokens) {
    if (token.type !== 'fontWeight') continue;
    if (typeof token.value !== 'number') continue;
    if (token.cssProperty === undefined) continue;
    if (!token.cssProperty.startsWith('--cinder-font-')) continue;
    byValue.set(String(token.value), token.cssProperty);
  }
  return new Map([...byValue].toSorted(([a], [b]) => a.localeCompare(b)));
}

function fontWeightLiterals(): readonly string[] {
  return [...fontWeightTokens().keys()];
}

/** `500 -> var(--cinder-font-medium)`, for the report and the closing message. */
function describeFontWeightMapping(): string {
  return [...fontWeightTokens()]
    .map(([value, property]) => `${value} -> var(${property})`)
    .join(', ');
}

/** Trims a float to its shortest CSS spelling: 0.2 not 0.200, 120 not 120.0. */
function formatNumber(value: number): string {
  return String(Number(value.toFixed(6)));
}

function escapeForPattern(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Spans the WHOLE declaration, from the property to its terminating `;`, with
 * the `s` flag so `[^;{}]` may cross newlines.
 *
 * The previous pattern used `.*?` under `m` alone, which stops at the first
 * newline — so a formatted multi-value declaration hid its durations entirely:
 *
 *     transition:
 *       transform 200ms ease,
 *       opacity 200ms ease;
 *
 * Two real bypasses (`navigation-bar.css`, `choice-grid-item.css`) sat behind
 * that blind spot and reported clean. `[^;{}]` rather than `[\s\S]` keeps the
 * match inside one declaration, so an unterminated value cannot run on into the
 * next rule and flag a literal that belongs to something else.
 */
export const TIMING_LITERAL_PATTERN = new RegExp(
  `(?:transition|animation)\\s*:[^;{}]*?\\b(?:${durationLiterals()
    .map(escapeForPattern)
    .join('|')})\\b`,
  's',
);

/**
 * Font-weight literals that should use design tokens, derived from the
 * `fontWeight` tokens the corpus declares. The previous hand-written pattern
 * covered only 500 and 600, silently permitting raw `400` and `700` even though
 * both have tokens.
 */
export const FONT_WEIGHT_LITERAL_PATTERN = new RegExp(
  `^\\s*font-weight\\s*:\\s*(?:${fontWeightLiterals().join('|')})\\s*;`,
  'm',
);

/**
 * Focus/selection ring width literals — specifically those that should use tokens.
 *
 * Matches two forms that are clearly bypassing the token system:
 *   1. `outline: 2px solid transparent` — the invisible-outline + box-shadow
 *      focus ring pattern where `transparent` should always accompany
 *      `var(--cinder-ring-width)`. Forced-colors overrides use system colors
 *      (ButtonText, Highlight, CanvasText), NOT transparent — so this pattern
 *      is safe to require token usage for.
 *   2. `0 0 0 2px var(--cinder-ring...` or `0 0 0 4px var(--cinder-ring...` —
 *      the two-stop ring box-shadow where 2px is the offset and 4px is
 *      offset+ring (should use `var(--cinder-ring-offset)` and
 *      `calc(var(--cinder-ring-offset) + var(--cinder-ring-width))`).
 *
 * Intentionally does NOT match:
 *   - `outline: 2px solid ButtonText/Highlight/CanvasText` — forced-colors system
 *     color overrides, which are correct and must use literal system color keywords.
 *   - `outline: 2px dashed ...` — structural drop-target indicators (sortable-list,
 *     kanban-board placeholders), which are NOT focus rings and are out of scope.
 *   - `outline: 2px solid white` — deliberate lightbox white-over-photo contrast
 *     (documented allowlist exception in focus-ring-policy.md).
 */
export const RING_WIDTH_LITERAL_PATTERN =
  /^\s*outline\s*:\s*2px\s+solid\s+transparent\b|0\s+0\s+0\s+(?:2|4)px\s+var\(--cinder-ring/m;

/**
 * Declarations whose value can carry a border width: `border`, its logical and
 * physical side forms, `border-width`, `outline` and `box-shadow`. Not
 * `outline-offset` (a gap), `border-radius`, `border-spacing` or `border-image`.
 */
export const BORDER_DECLARATION_PATTERN =
  /(?:^|[;{\s])((?:border(?:-(?:block|inline|top|right|bottom|left)(?:-(?:start|end))?)?(?:-width)?|outline|box-shadow))\s*:\s*([^;{}]*)/g;

/** A forced-colors override names a system colour; its hairline is exempt. */
const SYSTEM_COLOUR_PATTERN =
  /\b(?:Canvas|CanvasText|Highlight|HighlightText|ButtonText|ButtonBorder|ButtonFace|LinkText|GrayText|Mark|MarkText|SelectedItem|SelectedItemText)\b/;

const RAW_ONE_PIXEL = /^(?:1px|0?\.0625rem|-1px|-0?\.0625rem)$/;

/** Removes every parenthesised group, innermost first, so colour functions drop out. */
function stripGroups(value: string): string {
  let previous: string;
  let stripped = value;
  do {
    previous = stripped;
    stripped = stripped.replace(/\([^()]*\)/g, ' ');
  } while (stripped !== previous);
  return stripped;
}

/** True when one box-shadow layer is an edge: zero blur and a one-pixel offset or spread. */
function isEdgeShadowLayer(layer: string): boolean {
  const lengths = stripGroups(layer)
    .split(/\s+/)
    .filter((token) => /^-?[\d.]+(?:px|rem)?$/.test(token));
  if (lengths.length < 3 || lengths.length > 4) return false;
  const [offsetX, offsetY, blur, spread] = lengths;
  if (!/^0(?:px)?$/.test(blur ?? '')) return false;
  return [offsetX, offsetY, spread].some((length) => RAW_ONE_PIXEL.test(length ?? ''));
}

/**
 * Every declaration in a CSS surface that draws a border, outline or edge shadow
 * with a hard-coded one-pixel width instead of `var(--cinder-border-width)`.
 * The surface should already have comments and var() fallbacks stripped.
 */
export function rawBorderWidthDeclarations(surface: string): string[] {
  const found: string[] = [];
  for (const match of surface.matchAll(BORDER_DECLARATION_PATTERN)) {
    const property = match[1] ?? '';
    const value = match[2] ?? '';
    if (SYSTEM_COLOUR_PATTERN.test(value)) continue;
    const flagged =
      property === 'box-shadow'
        ? value.split(/,(?![^(]*\))/).some(isEdgeShadowLayer)
        : stripGroups(value)
            .split(/\s+/)
            .some((token) => /^(?:1px|0?\.0625rem)$/.test(token));
    if (flagged) found.push(`${property}: ${value.trim()}`);
  }
  return found;
}

// ── Allowlist ─────────────────────────────────────────────────────────────────

/**
 * Source-relative POSIX paths (relative to `src/components/`) that are
 * permitted to retain specific literal patterns. Each entry carries a reason.
 * Use sparingly — the goal is zero entries.
 */
export const LITERAL_ALLOWLIST: Array<{ path: string; pattern: RegExp; reason: string }> = [
  // theme-switch.css is being moved onto the border-width token by the integration
  // lane. Remove this entry once that lands; it exists only so this check can ship first.
  {
    path: 'theme-switch/theme-switch.css',
    pattern: BORDER_DECLARATION_PATTERN,
    reason: 'migrated by the integration lane',
  },
  // image-lightbox: the CSS close/nav `outline: 2px solid white` is a documented
  // exception (documentation/focus-ring-policy.md § Deviations — white-over-photo contrast).
  // It is not a token bypass but a deliberate literal white ring over a dark photo.
  // Allowed by the focus-ring policy appendix; excluded here because it
  // is outside our three targeted ring patterns (no 0 0 0 2px ring, no outline: 2px
  // in a focus-ring-width context — the white outline is a color-override, not a
  // width-only raw 2px focus ring).
];

// ── Extraction ────────────────────────────────────────────────────────────────

/** Strips block comments, preserving line count. */
function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => {
    const newlines = comment.match(/\n/g)?.length ?? 0;
    return ' ' + '\n'.repeat(newlines);
  });
}

/** Extracts only the `<style>` block content for a `.svelte` file. */
function extractStyleSurface(source: string, isSvelte: boolean): string {
  if (!isSvelte) return source;
  const styleBlock = /<style\b[^>]*>([\s\S]*?)<\/style>/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = styleBlock.exec(source)) !== null) {
    const blockStart = match.index + match[0].indexOf('>') + 1;
    const blockEnd = blockStart + (match[1]?.length ?? 0);
    result += source.slice(lastIndex, blockStart).replace(/[^\n]/g, ' ');
    result += source.slice(blockStart, blockEnd);
    lastIndex = blockEnd;
  }
  result += source.slice(lastIndex).replace(/[^\n]/g, ' ');
  return result;
}

/** True for test/spec sources, which are never part of the authoring rule. */
function isTestPath(relativePath: string): boolean {
  return (
    /(?:^|\/)__tests__\//.test(relativePath) ||
    /\.(?:test|spec)\.[cm]?tsx?$/.test(relativePath) ||
    /\.examples?\.json$/.test(relativePath)
  );
}

// ── Violation type ────────────────────────────────────────────────────────────

export type LiteralClass = 'timing' | 'font-weight' | 'ring-width' | 'border-width';

export type LiteralViolation = {
  /** Source-relative POSIX path from src/components. */
  filePath: string;
  /** Which class of literal was matched. */
  literalClass: LiteralClass;
};

// ── Scanner ───────────────────────────────────────────────────────────────────

/** Strips var() calls from a CSS surface, replacing them with empty var(). */
function stripVarCalls(source: string): string {
  // Iteratively strip innermost var() calls so nested vars are handled.
  let previous: string;
  let stripped = source;
  do {
    previous = stripped;
    // Replace var(--name, fallback) → var() to remove fallback literals from
    // matching. The empty var() is kept so line numbers are preserved.
    stripped = stripped.replace(/var\([^()]*\)/g, (match) => match.replace(/[^\n]/g, ' '));
  } while (stripped !== previous);
  return stripped;
}

export async function scan(): Promise<LiteralViolation[]> {
  const violations: LiteralViolation[] = [];
  const glob = new Glob('**/*.{css,svelte}');

  const sources: Array<{ relativePath: string; absolutePath: string; reportedPath: string }> = [];
  for (const root of cinderComponentSources()) {
    for await (const relativePath of glob.scan({ cwd: root })) {
      sources.push({
        relativePath,
        absolutePath: join(root, relativePath),
        reportedPath: `src/components/${relativePath}`,
      });
    }
  }
  // The shared surface partials and utility classes draw borders for every component.
  for (const relativePath of ['utilities.css']) {
    sources.push({
      relativePath,
      absolutePath: join(stylesSource, relativePath),
      reportedPath: `src/styles/${relativePath}`,
    });
  }
  for await (const relativePath of new Glob('components/*.css').scan({ cwd: stylesSource })) {
    sources.push({
      relativePath,
      absolutePath: join(stylesSource, relativePath),
      reportedPath: `src/styles/${relativePath}`,
    });
  }

  for (const { relativePath, absolutePath, reportedPath } of sources) {
    if (isTestPath(relativePath)) continue;

    const isSvelte = relativePath.endsWith('.svelte');
    const rawSource = await Bun.file(absolutePath).text();
    // Strip comments and var() fallbacks before checking for literals.
    // This prevents `var(--cinder-duration-fast, 150ms)` from being flagged
    // (the 150ms is a legitimate token fallback, not a raw literal bypass).
    const surface = stripVarCalls(stripCssComments(extractStyleSurface(rawSource, isSvelte)));

    // Check allowlist
    const isAllowed = (pattern: RegExp) =>
      LITERAL_ALLOWLIST.some(
        (entry) => entry.path === relativePath && entry.pattern.source === pattern.source,
      );

    if (!isAllowed(TIMING_LITERAL_PATTERN) && TIMING_LITERAL_PATTERN.test(surface)) {
      violations.push({ filePath: reportedPath, literalClass: 'timing' });
    }
    if (!isAllowed(FONT_WEIGHT_LITERAL_PATTERN) && FONT_WEIGHT_LITERAL_PATTERN.test(surface)) {
      violations.push({
        filePath: reportedPath,
        literalClass: 'font-weight',
      });
    }
    if (!isAllowed(RING_WIDTH_LITERAL_PATTERN) && RING_WIDTH_LITERAL_PATTERN.test(surface)) {
      violations.push({ filePath: reportedPath, literalClass: 'ring-width' });
    }
    if (!isAllowed(BORDER_DECLARATION_PATTERN) && rawBorderWidthDeclarations(surface).length > 0) {
      violations.push({ filePath: reportedPath, literalClass: 'border-width' });
    }
  }

  return violations;
}

// ── CLI ───────────────────────────────────────────────────────────────────────

function renderReport(violations: LiteralViolation[]): string {
  if (violations.length === 0) {
    return 'design-token-literals audit — OK (no raw timing/font-weight/ring-width literals found in component CSS).\n';
  }

  const byClass = new Map<LiteralClass, string[]>();
  for (const violation of violations) {
    const list = byClass.get(violation.literalClass) ?? [];
    list.push(violation.filePath);
    byClass.set(violation.literalClass, list);
  }

  let report =
    'design-token-literals audit — raw design-token literals detected in component CSS:\n\n';

  const classDescriptions: Record<LiteralClass, string> = {
    timing: `Timing literals (${durationLiterals().join(' / ')}) — use var(--cinder-duration-*) tokens.`,
    'font-weight': `Font-weight literals — use the matching token: ${describeFontWeightMapping()}.`,
    'ring-width':
      'Ring-width literals (outline: 2px / 0 0 0 2px / 0 0 0 4px) — use var(--cinder-ring-width) with calc() where needed.',
    'border-width':
      'Raw 1px border, outline or edge box-shadow width — use var(--cinder-border-width) (calc(var(--cinder-border-width) * -1) for a negative offset).',
  };

  for (const [literalClass, files] of byClass) {
    report += `## ${literalClass}: ${files.length} file(s)\n`;
    report += `   ${classDescriptions[literalClass]}\n`;
    for (const filePath of files.toSorted()) {
      report += `   ${filePath}\n`;
    }
    report += '\n';
  }

  return report;
}

async function main(): Promise<void> {
  const strict = process.argv.includes('--strict');
  if (process.argv.includes('--browser-fixtures')) {
    await checkBrowserFixtureLiterals({
      strict,
      update: process.argv.includes('--update-baseline'),
    });
    return;
  }
  const violations = await scan();

  process.stdout.write(renderReport(violations));

  if (strict && violations.length > 0) {
    process.stderr.write(
      `\nFound ${violations.length} raw design-token literal(s) in component CSS.\n` +
        `Replace timing literals with var(--cinder-duration-*) tokens,\n` +
        `font-weight literals with the matching token (${describeFontWeightMapping()}),\n` +
        `ring-width literals with var(--cinder-ring-width) (using calc() for offsets),\n` +
        `and a raw 1px border, outline or edge box-shadow with var(--cinder-border-width).\n`,
    );
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

if (import.meta.main) {
  await main();
}
