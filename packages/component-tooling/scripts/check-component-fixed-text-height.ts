/**
 * Fixed-height text ratchet for Cinder component styles.
 *
 * What it catches: a component CSS rule that gives an element which holds text
 * (or a consumer's content) a fixed `block-size` or `height`. A fixed box clips
 * its text the moment the reader enlarges the text to 200% or the label wraps to
 * a second line (Loupe UI-223; the defect was found in six components). The
 * right declaration is `min-block-size`, which grows with the content, so a
 * control keeps its designed size at the default text size and never clips.
 *
 * How it decides a box holds text. It parses each stylesheet and looks at every
 * `block-size`/`height` declaration whose value is a fixed length, then DROPS the
 * rule as a non-text box when any of these hold, so the baseline lists only
 * likely text holders:
 *
 *   - the value is not a bounded length: a keyword, a percentage, a viewport
 *     unit (`dvh`, `vh`: a scroll surface or sheet detent), `lh` (it scales with
 *     the text it is set from), or `auto`/`inherit`/`unset`/`0`;
 *   - the value is at most 0.5rem (8px): too small to hold a line of text, so it
 *     is a hairline, a dot, a bar or a visually hidden 1px box;
 *   - the selector's last compound names a non-text box: an icon, glyph, svg,
 *     chevron, caret, spinner, dot, marker, swatch, thumb, track, rail, handle,
 *     grabber, connector, rule, tick, arrow, progress or indicator, an image,
 *     avatar, art or media box, a skeleton placeholder, a screen-reader-only or
 *     live-region box, a scroll viewport, a drag preview, a chart `span` legend
 *     key, or a close/remove/clear/copy button (an icon-only control);
 *   - the selector carries `[data-cinder-icon-only]`, or names a virtualised
 *     row or list anywhere (windowing needs a fixed row height);
 *   - the selector ends in a pseudo-element (`::before`, `::after`,
 *     `::-webkit-scrollbar`): a generated box carries no consumer text.
 *
 * The heuristic is deliberately conservative toward flagging, so the baseline
 * holds some false positives (a fixed-size segment that is really a bar). They
 * stay in the baseline until someone looks at them; the baseline is a ratchet
 * and a false positive costs nothing but a line.
 *
 * Ratchet: `component-fixed-text-height-baseline.json` records every site that
 * exists today as `selector | property`, per file. A site not in the baseline
 * fails (a new fixed-height text box), and a baseline entry the stylesheet no
 * longer has also fails, so the list can only shrink. Retuning a value does not
 * change a site; only adding or removing the declaration does.
 *
 * Modes: default prints the report and exits 1 on any difference. `--update-baseline`
 * removes entries that are gone and refuses to add a new one.
 *
 * Review date: 2027-03-15. Keep it only if it has caught a new site by then.
 */

import { Glob } from 'bun';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'postcss';

const repository = resolve(import.meta.dir, '../../..');
const baselinePath = join(import.meta.dir, 'component-fixed-text-height-baseline.json');
// Every component workspace holds its stylesheets under its own `src/components`, and core keeps
// the shared utilities.
const roots = [
  ...readdirSync(join(repository, 'components'))
    .toSorted()
    .filter((workspace) =>
      existsSync(join(repository, 'components', workspace, 'src', 'components')),
    )
    .map((workspace) => ({
      directory: `components/${workspace}/src/components`,
      pattern: '**/*.css',
    })),
  { directory: 'components/core/src/styles', pattern: 'utilities.css' },
  { directory: 'components/core/src/styles', pattern: 'components/*.css' },
];

type Baseline = Record<string, readonly string[]>;

/** Keywords and units that never describe a bounded fixed box. */
const UNBOUNDED_VALUE =
  /^(?:auto|inherit|unset|initial|revert|fit-content|min-content|max-content|0)$/i;
const FLEXIBLE_UNIT = /%|\b[\d.]*(?:d|s|l)?v[hw]\b|\b[\d.]*(?:cqb|cqh|lh)\b/i;

/** Class or element name fragments that mark a box which cannot hold text. */
const NON_TEXT_BOX =
  /icon|glyph|svg|chevron|caret|spinner|dot\b|__dot|marker|swatch|thumb|track|ramp|rail|handle|grabber|pill|connector|rule\b|__rule|tick|arrow|progress|indicator|image|\bimg\b|avatar|__art|media|skeleton|sr-only|live|announcer|sentinel|proxy|anchor|viewport|drag-preview|\bspan\b|plot|star|fold|tail|check\b|__check|monogram|leading-tile|logo|photo|line\b|__line|stamp|\bpicture\b|\bvideo\b|placeholder|backdrop|resizer|switch|playhead|disclosure|mark\b|__mark|pending|unknown|cursor|checkbox|radio\b|__radio|toggle\b|__remove|__clear|__dismiss|__close|__copy|__toggle|__control|__cell-token|__social-link|:only-child/i;

const SELECTOR_TAIL_PSEUDO_ELEMENT = /::?(?:before|after|-webkit-[\w-]+)\s*$/;

/** The text after the last combinator, outside brackets and parentheses. */
function lastCompound(selector: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const character = selector[index];
    if (character === '(' || character === '[') depth += 1;
    else if (character === ')' || character === ']') depth -= 1;
    else if (depth === 0 && /[\s>+~]/.test(character ?? '')) start = index + 1;
  }
  return selector.slice(start);
}

/** Splits a selector list on its top-level commas. */
function splitSelectorList(list: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const character = list[index];
    if (character === '(' || character === '[') depth += 1;
    else if (character === ')' || character === ']') depth -= 1;
    else if (character === ',' && depth === 0) {
      selectors.push(list.slice(start, index));
      start = index + 1;
    }
  }
  selectors.push(list.slice(start));
  return selectors.map((selector) => selector.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** A length the box is fixed to, in rem or px or em; `undefined` when it is not a bounded size. */
function fixedLengthInRem(value: string): number | undefined {
  const trimmed = value.trim();
  if (UNBOUNDED_VALUE.test(trimmed) || FLEXIBLE_UNIT.test(trimmed)) return undefined;
  // A rule drawn at the border width is a hairline, not a box that holds text.
  if (/border-width/.test(trimmed)) return undefined;
  const literal = /^(-?[\d.]+)(rem|px|em)$/.exec(trimmed);
  if (literal) {
    const amount = Number.parseFloat(literal[1] ?? '0');
    return literal[2] === 'px' ? amount / 16 : amount;
  }
  // `var()`, `calc()`, `min()`, `max()`: a computed fixed size of unknown magnitude.
  return Number.POSITIVE_INFINITY;
}

/** True when this selector names a box that is likely to hold text. */
function isTextCandidate(selector: string): boolean {
  if (SELECTOR_TAIL_PSEUDO_ELEMENT.test(selector)) return false;
  if (/data-cinder-icon-only|virtual/.test(selector)) return false;
  const compound = lastCompound(selector).replace(/:(?:not|has)\([^)]*\)/g, '');
  return !NON_TEXT_BOX.test(compound);
}

/** `selector | property` for every fixed-height rule in one stylesheet that likely holds text. */
export function fixedTextHeightSites(source: string): string[] {
  const sites: string[] = [];
  const root = parse(source);
  root.walkRules((rule) => {
    rule.walkDecls(/^(?:block-size|height)$/, (declaration) => {
      if (declaration.parent !== rule) return;
      const length = fixedLengthInRem(declaration.value);
      if (length === undefined || length <= 0.5) return;
      const selectors = splitSelectorList(rule.selector).filter(isTextCandidate);
      if (selectors.length === 0) return;
      sites.push(`${selectors.join(', ')} | ${declaration.prop}`);
    });
  });
  return sites.toSorted();
}

export async function currentSites(): Promise<Baseline> {
  const found: Record<string, string[]> = {};
  for (const { directory, pattern } of roots) {
    const cwd = join(repository, directory);
    for await (const relativePath of new Glob(pattern).scan({ cwd })) {
      const sites = fixedTextHeightSites(await Bun.file(join(cwd, relativePath)).text());
      if (sites.length > 0) found[`${directory}/${relativePath}`] = sites;
    }
  }
  return Object.fromEntries(Object.entries(found).toSorted(([a], [b]) => a.localeCompare(b)));
}

/** Multiset difference: entries of `left` not matched one-for-one in `right`. */
export function subtractSites(left: readonly string[], right: readonly string[]): string[] {
  const remaining = [...right];
  const extra: string[] = [];
  for (const site of left) {
    const index = remaining.indexOf(site);
    if (index === -1) extra.push(site);
    else remaining.splice(index, 1);
  }
  return extra;
}

export type RatchetResult = { added: string[]; removed: string[] };

/** Compares the current sites with the baseline, per file. */
export function compareToBaseline(current: Baseline, baseline: Baseline): RatchetResult {
  const added: string[] = [];
  const removed: string[] = [];
  for (const file of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
    const now = current[file] ?? [];
    const before = baseline[file] ?? [];
    for (const site of subtractSites(now, before)) added.push(`${file}: ${site}`);
    for (const site of subtractSites(before, now)) removed.push(`${file}: ${site}`);
  }
  return { added, removed };
}

async function main(): Promise<void> {
  const current = await currentSites();
  const baseline = JSON.parse(await Bun.file(baselinePath).text()) as Baseline;
  const { added, removed } = compareToBaseline(current, baseline);

  if (process.argv.includes('--update-baseline')) {
    if (added.length > 0) {
      process.stderr.write(
        `Refusing to add ${added.length} site(s) to the baseline; use min-block-size instead:\n${added.join('\n')}\n`,
      );
      process.exitCode = 1;
      return;
    }
    await Bun.write(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    process.stdout.write(`Baseline updated: removed ${removed.length} fixed site(s).\n`);
    return;
  }

  if (added.length === 0 && removed.length === 0) {
    const total = Object.values(current).reduce((sum, sites) => sum + sites.length, 0);
    process.stdout.write(`fixed-text-height ratchet: OK (${total} baselined site(s)).\n`);
    return;
  }
  if (added.length > 0) {
    process.stderr.write(
      `New fixed block-size/height on a text-bearing element (it clips at 200% text size). ` +
        `Use min-block-size so the box grows with its content:\n${added.join('\n')}\n`,
    );
  }
  if (removed.length > 0) {
    process.stderr.write(
      `Baseline entries that no longer exist; run \`bun check-component-fixed-text-height.ts --update-baseline\` ` +
        `to shrink it:\n${removed.join('\n')}\n`,
    );
  }
  process.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
