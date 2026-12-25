/**
 * Export snapshot, gating, artifacts and the clipboard fallback (COR-486). Evaluating
 * and planning a real theme happens at module scope, untimed.
 */

import { CINDER_BASE } from '@lostgradient/cinder/tokens/runtime';
import { describe, expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import { catalogueRows } from './theme-builder-catalogue.ts';
import { reportFindings } from './theme-check-engine.ts';
import { distinctOfSeverity } from './theme-check-grouping.ts';
import { applyEdit, createDraft } from './theme-draft.ts';
import { createEnvelope, parseThemeEnvelope } from './theme-envelope.ts';
import { copyOrDownload, downloadFile } from './theme-export-delivery.ts';
import { planExports, type ExportArtifact } from './theme-export-plan.ts';
import { snapshotIsCurrent, takeExportSnapshot } from './theme-export-snapshot.ts';
import { preflightImport } from './theme-import-preflight.ts';
import { editedEnvelope, evaluator } from './theme-interchange-test-support.ts';

// From the catalogue generated from the token source, so a new CSS-only token needs no edit here.
const cssOnlyPaths = catalogueRows
  .filter((row) => row.edit === 'css-only')
  .map((row) => row.path)
  .toSorted();

const draft = createDraft(editedEnvelope());
const snapshot = await takeExportSnapshot(draft, evaluator);
const released = planExports(snapshot, true);

// A translucent page surface has no known backdrop, so its contrast cannot be measured and
// every pairing on it needs review.
const translucent = applyEdit(createDraft(createEnvelope('glass', 'Glass', cinderThemeBase())), {
  kind: 'set-override',
  scope: 'light',
  path: 'surface.base',
  node: { $type: 'color', $value: { colorSpace: 'oklch', components: [1, 0, 0], alpha: 0.5 } },
});
if (!translucent.ok) throw new Error('the translucent surface edit was rejected');
const reviewSnapshot = await takeExportSnapshot(translucent.draft, evaluator);
const held = planExports(reviewSnapshot, false);
const artifact = (plan: typeof released, kind: ExportArtifact['kind']): ExportArtifact =>
  plan.artifacts.find((a) => a.kind === kind)!;

const pristine = await takeExportSnapshot(
  createDraft(createEnvelope('plain', 'Plain', cinderThemeBase())),
  evaluator,
);

describe('the snapshot', () => {
  test('is the exact revision checked and goes stale when the draft moves on', () => {
    expect(snapshot.revision).toBe(draft.revision);
    expect(snapshot.sourceIsValid).toBe(true);
    expect(snapshot.baseIsCurrent).toBe(true);
    expect(snapshotIsCurrent(snapshot, draft)).toBe(true);
    expect(snapshotIsCurrent(snapshot, { ...draft, revision: draft.revision + 1 })).toBe(false);
    expect(snapshotIsCurrent(snapshot, null)).toBe(false);
  });
});

describe('the source envelope', () => {
  const source = artifact(released, 'source');

  // Named after the theme alone, with a plain heading (UX audit C6); the description still says
  // what the format is.
  test('is called the source file, says it is not DTCG, and is named after the theme', () => {
    expect(source.title).toBe('Source file');
    expect(source.description).toContain('not a standard DTCG document');
    expect(source.files[0]?.filename).toBe('edited-theme.cinder-theme.json');
    expect(source.caveat).toBeNull();
  });

  test('is lossless: it parses back to the identical envelope with aliases unflattened', () => {
    const parsed = parseThemeEnvelope(source.files[0]!.text);
    expect(parsed.ok && parsed.envelope).toEqual(snapshot.envelope);
    expect(source.files[0]!.text).toContain('"$value": "{radius.medium}"');
  });

  test('is available and labeled unvalidated for an invalid source', async () => {
    const broken = createDraft({
      ...snapshot.envelope,
      overrides: {
        ...snapshot.envelope.overrides,
        shared: { radius: { medium: { $type: 'dimension', $value: '{radius.nowhere}' } } },
      },
    });
    const invalid = await takeExportSnapshot(broken, evaluator);
    const plan = planExports(invalid, true);
    expect(artifact(plan, 'source').available).toBe(true);
    expect(artifact(plan, 'source').caveat).toBe('Has errors');
    expect(artifact(plan, 'css').available).toBe(false);
    expect(artifact(plan, 'tailwind').available).toBe(false);
    expect(artifact(plan, 'portable').available).toBe(false);
    expect(artifact(plan, 'report').available).toBe(true);
  });

  test('exports and re-imports to the identical draft state', async () => {
    const reimported = await preflightImport(source.files[0]!.text, 'r.json', pristine.envelope);
    expect(reimported.candidate?.kind).toBe('envelope');
    const { envelope } = reimported.candidate!;
    expect(envelope.overrides).toEqual(snapshot.envelope.overrides);
    expect(envelope.cssOverrides).toEqual(snapshot.envelope.cssOverrides);
    expect(envelope.name).toBe(snapshot.envelope.name);
    expect(envelope.base.sourceDigest).toBe(CINDER_BASE.sourceDigest);
  });
});

describe('gating', () => {
  test('needs-review items hold both CSS formats and portable until acknowledged', () => {
    expect(reviewSnapshot.readiness).toBe('needs-review');
    expect(held.acknowledgeable).toBeGreaterThan(0);
    expect(artifact(held, 'css').available).toBe(false);
    expect(artifact(held, 'css').blockedReason).toContain('acknowledgement');
    expect(artifact(held, 'tailwind').blockedReason).toBe(artifact(held, 'css').blockedReason);
    expect(artifact(held, 'tailwind').files).toEqual([]);
    expect(artifact(held, 'source').available).toBe(true);
    expect(artifact(held, 'report').available).toBe(true);
  });

  test('the acknowledgement counts each finding once, not once per motion setting', () => {
    expect(held.acknowledgeable).toBeGreaterThan(0);
    expect(held.acknowledgeable).toBeLessThan(reviewSnapshot.counts['needs-review']);
  });

  test('advisories alone never hold an export', () => {
    expect(snapshot.counts['needs-review']).toBe(0);
    expect(snapshot.counts.advisory).toBeGreaterThan(0);
    const unacknowledged = planExports(snapshot, false);
    expect(unacknowledged.acknowledgeable).toBe(0);
    for (const kind of ['css', 'tailwind', 'portable'] as const) {
      expect(artifact(unacknowledged, kind).available).toBe(true);
    }
  });

  test('an accessibility error blocks CSS and portable exports but not source or report', async () => {
    const bad = createDraft({
      ...snapshot.envelope,
      overrides: {
        ...snapshot.envelope.overrides,
        light: {
          text: {
            default: {
              $type: 'color',
              $value: { colorSpace: 'srgb', components: [0.95, 0.95, 0.95] },
            },
          },
        },
      },
    });
    const snap = await takeExportSnapshot(bad, evaluator);
    expect(snap.readiness).toBe('blocked-accessibility-errors');
    const plan = planExports(snap, true);
    // Counted as the checks list shows them: one failure in every motion setting is one error.
    const distinct = distinctOfSeverity(reportFindings(snap.report), 'accessibility-error');
    expect(distinct).toBeLessThan(snap.counts['accessibility-error']);
    expect(artifact(plan, 'css').blockedReason).toStartWith(`${distinct} accessibility`);
    for (const kind of ['css', 'tailwind', 'portable'] as const) {
      expect(artifact(plan, kind).available).toBe(false);
      expect(artifact(plan, kind).blockedReason).toContain('accessibility');
      expect(artifact(plan, kind).files).toEqual([]);
    }
    expect(artifact(plan, 'source').available).toBe(true);
    expect(artifact(plan, 'report').available).toBe(true);
  });

  test('a base this build does not ship exports its source only', async () => {
    const other = {
      ...snapshot.envelope,
      base: { ...snapshot.envelope.base, sourceDigest: 'sha256:another-corpus' },
    };
    const snap = await takeExportSnapshot(createDraft(other), evaluator);
    const plan = planExports(snap, true);
    expect(snap.baseIsCurrent).toBe(false);
    expect(artifact(plan, 'source').caveat).toBe('Has errors');
    expect(artifact(plan, 'css').blockedReason).toContain('older version of Cinder');
    expect(artifact(plan, 'tailwind').blockedReason).toBe(artifact(plan, 'css').blockedReason);
    expect(artifact(plan, 'report').files[0]!.text).toContain('"matchesThisBuild": false');
  });

  test('a draft saved under another label for this digest exports relabelled as this build (COR-231)', async () => {
    // A draft restored from before the stamp says `workspace`; any label other than this build's
    // proves the relabelling, since tests run Cinder's unstamped source.
    const relabelled = {
      ...snapshot.envelope,
      base: { ...snapshot.envelope.base, packageVersion: '0.0.1-saved-earlier' },
    };
    const snap = await takeExportSnapshot(createDraft(relabelled), evaluator);
    expect(snap.baseIsCurrent).toBe(true);
    expect(snap.envelope.base.packageVersion).toBe(CINDER_BASE.packageVersion);
    const plan = planExports(snap, true);
    for (const kind of ['source', 'report'] as const) {
      const text = artifact(plan, kind).files[0]!.text;
      expect(text).toContain(CINDER_BASE.packageVersion);
      expect(text).not.toContain('0.0.1-saved-earlier');
    }
    expect(artifact(plan, 'report').files[0]!.text).toContain('"matchesThisBuild": true');
  });
});

describe('deployment CSS', () => {
  const css = artifact(released, 'css');
  test('is a complete theme in the cinder-theme layer, with the edits and CSS-only edit', () => {
    expect(css.available).toBe(true);
    const text = css.files[0]!.text;
    expect(css.files[0]!.filename).toBe('edited-theme.css');
    expect(text).toContain('@layer cinder-theme {');
    expect(text).toContain('--cinder-radius-md: 5px;');
    expect(text).toContain('--cinder-carousel-slide-size: 80%;');
    expect(text).toContain(`Cinder ${CINDER_BASE.packageVersion} ${CINDER_BASE.sourceDigest}`);
    expect(text).toContain('environment');
  });
});

describe('Tailwind v4 CSS', () => {
  test('aliases each supported family to the same theme variables across contexts', () => {
    const tailwind = artifact(released, 'tailwind');
    expect(tailwind.available).toBe(true);
    const file = tailwind.files[0]!;
    expect(file.filename).toBe('edited-theme.tailwind-theme.css');
    expect(file.mime).toBe('text/css');
    const [theme, aliases] = file.text.split('@theme inline {\n');
    const deployment = artifact(released, 'css').files[0]!.text;
    expect(theme?.slice(theme.indexOf('@layer'))).toBe(
      `${deployment.slice(deployment.indexOf('@layer'))}\n`,
    );
    expect(theme).toContain('--cinder-radius-md: 5px;');
    expect(theme).toContain('--cinder-radius-lg: 14px;');
    for (const alias of [
      '--color-surface: var(--cinder-surface);',
      '--color-text-default: var(--cinder-text-default);',
      '--font-sans: var(--cinder-font-sans);',
      '--font-weight-heading: var(--cinder-font-heading);',
      '--text-medium: var(--cinder-text-md);',
      '--text-page-title: var(--cinder-text-page-title);',
      '--leading-normal: var(--cinder-leading-normal);',
      '--tracking-display: var(--cinder-tracking-display);',
      '--spacing-1: var(--cinder-space-1);',
      '--spacing-stack: var(--cinder-gap-stack);',
      '--spacing-card: var(--cinder-pad-card);',
      '--radius-medium: var(--cinder-radius-md);',
      '--shadow-overlay: var(--cinder-shadow-overlay);',
    ]) {
      expect(aliases).toContain(alias);
    }
    expect(aliases).not.toContain('--radius-md:');
    expect(aliases).not.toContain('--cinder-button-');
    expect(aliases).not.toContain('--color-specimen-accent:');
    expect(aliases).toMatch(/^(?:  --[a-z0-9-]+: var\(--cinder-[a-z0-9-]+\);\n)+\}\n$/);
  });
});

describe('portable DTCG documents', () => {
  const exported = artifact(released, 'portable');

  test('names the CSS-only tokens it leaves out and writes no placeholder', () => {
    for (const { path } of released.portable.omitted) {
      expect(exported.detail).toContain(`\`${path}\``);
    }
    // The rows are told apart by what differs, not by a long name that mostly repeats.
    expect(exported.files.map((file) => file.label)).toEqual([
      'Light mode, default motion',
      'Light mode, reduced motion',
      'Light mode, forced reduced motion',
      'Dark mode, default motion',
      'Dark mode, reduced motion',
      'Dark mode, forced reduced motion',
      'Report on what was left out',
    ]);
    expect(released.portable.omitted.map((o) => o.path)).toEqual(cssOnlyPaths);
    const files = exported.files;
    expect(files.length).toBe(7);
    expect(files.at(-1)?.filename).toEndWith('.portability-report.json');
    for (const file of files.slice(0, 6)) {
      expect(file.text).not.toContain('"slide-size"');
      expect(file.text).not.toContain('"cssRecipe"');
      expect(file.text).not.toContain('com.lostgradient.cinder"');
    }
  });

  test('has one document per context, named theme-mode-motion, keeping aliases and extensions', () => {
    const names = released.portable.documents.map((d) => d.filename);
    expect(names).toEqual([
      'edited-theme-light-default.tokens.json',
      'edited-theme-light-reduced.tokens.json',
      'edited-theme-light-forced-reduced-motion.tokens.json',
      'edited-theme-dark-default.tokens.json',
      'edited-theme-dark-reduced.tokens.json',
      'edited-theme-dark-forced-reduced-motion.tokens.json',
    ]);
    const dark = released.portable.documents[3]!.document as any;
    expect(dark.radius.large.$value).toEqual({ value: 14, unit: 'px' });
    expect(dark.radius.small.$value).toBe('{radius.medium}');
    expect(dark.radius.small.$description).toBe('Follows medium.');
    const light = released.portable.documents[0]!.document as any;
    expect(light.radius.large.$value).not.toEqual({ value: 14, unit: 'px' });
    expect(light.specimen.accent.$extensions).toEqual({ 'com.example.vendor': { keep: true } });
  });

  test('includes an unbound Source token in every context and reports what it dropped', () => {
    expect(released.portable.sourceTokensIncluded).toBe(1);
    for (const doc of released.portable.documents) {
      expect((doc.document as any).specimen.accent.$type).toBe('color');
    }
    expect(released.portable.recipesNotExported.length).toBeGreaterThan(0);
    expect(released.portable.metadataStripped).toBeGreaterThan(300);
  });

  test('the portability report says what was omitted and that nothing replaced it', () => {
    const report = JSON.parse(exported.files.at(-1)!.text);
    expect(report.complete).toBe(false);
    expect(report.omittedTokens.length).toBe(cssOnlyPaths.length);
    expect(report.summary).toContain('No placeholder');
    expect(report.cinderBase.sourceDigest).toBe(CINDER_BASE.sourceDigest);
  });

  test('a document re-imports as a supported DTCG document without CSS bindings', async () => {
    const dark = released.portable.documents[3]!;
    const result = await preflightImport(dark.text, dark.filename, pristine.envelope);
    expect(result.outcome).toBe('dtcg-document');
  });
});

describe('the validation report', () => {
  const report = JSON.parse(artifact(released, 'report').files[0]!.text);

  test('names the exact Cinder base, the revision and the findings summary', () => {
    expect(report.cinderBase).toEqual({
      packageVersion: CINDER_BASE.packageVersion,
      sourceDigest: CINDER_BASE.sourceDigest,
      matchesThisBuild: true,
    });
    expect(report.checked.revision).toBe(draft.revision);
    expect(report.checked.contexts).toHaveLength(6);
    expect(Object.keys(report.findings.summary)).toContain('accessibility-error');
  });

  test('lists the remaining limitations and is not a certification', () => {
    const text = report.limitations.join(' ');
    expect(text).toContain('not an accessibility certification');
    expect(text).toContain('environment');
    expect(text).toContain('not a standard DTCG document');
  });

  test('is deterministic for a revision', () => {
    const again = planExports(snapshot, true);
    expect(artifact(again, 'report').files[0]!.text).toBe(
      artifact(released, 'report').files[0]!.text,
    );
  });
});

describe('delivery', () => {
  const file = { filename: 'a.json', mime: 'application/json', text: '{}' };

  test('copies when the clipboard works and downloads nothing', async () => {
    const copied: string[] = [];
    const downloads: string[] = [];
    const result = await copyOrDownload(file, {
      writeText: async (text) => void copied.push(text),
      download: (f) => void downloads.push(f.filename),
    });
    expect(result.method).toBe('copied');
    expect(copied).toEqual(['{}']);
    expect(downloads).toEqual([]);
  });

  test.each([
    ['denied', async () => Promise.reject(new DOMException('denied', 'NotAllowedError'))],
    [
      'throws synchronously',
      () => {
        throw new Error('no clipboard');
      },
    ],
    ['absent', undefined],
  ])('falls back to a download when the clipboard is %s', async (_label, writeText) => {
    const downloads: string[] = [];
    const result = await copyOrDownload(file, {
      writeText: writeText as undefined,
      download: (f) => void downloads.push(f.text),
    });
    expect(result.method).toBe('downloaded');
    expect(result.message).toContain('downloaded instead');
    expect(downloads).toEqual(['{}']);
  });

  test('download hands the file over untouched', () => {
    const seen: string[] = [];
    expect(downloadFile(file, { download: (f) => void seen.push(f.filename) }).method).toBe(
      'downloaded',
    );
    expect(seen).toEqual(['a.json']);
  });
});
