/**
 * The reading roles in the theme builder (COR-3471): every token is a catalogue row, and an
 * edit to it reaches the CSS the preview draws.
 */

import { describe, expect, test } from 'bun:test';

import { catalogueRows, type CatalogueRow } from './theme-builder-catalogue.ts';
import { applyEdit } from './theme-draft.ts';
import { planExports } from './theme-export-plan.ts';
import { takeExportSnapshot } from './theme-export-snapshot.ts';
import { computeImpact } from './theme-impact.ts';
import { evaluator } from './theme-interchange-test-support.ts';
import { proposeDetach } from './theme-reference-edits.ts';
import { fixtureDraft } from './theme-reference-fixtures.ts';
import { evaluatedThemeOf } from './theme-token-dependents.ts';
import { buildEdit } from './theme-token-edit.ts';

const light = { colorMode: 'light', motion: 'default' } as const;
const rows = catalogueRows.filter((row) => row.cssProperty.startsWith('--cinder-reading-'));

/** What a person types into the row's editor, and the CSS it should produce. */
function typed(row: CatalogueRow): { text: string; css: string } {
  if (row.cssProperty === '--cinder-reading-measure') return { text: '72ch', css: '72ch' };
  if (row.cssProperty.endsWith('-letter-spacing')) {
    return row.edit === 'css-only'
      ? { text: '-0.03em', css: '-0.03em' }
      : { text: '{"value": 0.05, "unit": "rem"}', css: '0.05rem' };
  }
  if (row.cssProperty.endsWith('-font-size')) {
    return { text: '{"value": 1.2, "unit": "rem"}', css: '1.2rem' };
  }
  if (row.cssProperty.endsWith('-font-weight')) return { text: '550', css: '550' };
  return { text: '1.75', css: '1.75' };
}

// The shipped corpus is validated once, outside any test's time budget.
const draft = fixtureDraft();
evaluatedThemeOf(draft.envelope);

describe('a token whose em or ch unit lives in its recipe', () => {
  // Derived from the catalogue: every literal-editable token the stylesheet ships as `em` or `ch`.
  const unitRows = catalogueRows.filter(
    (row) => row.edit === 'recipe' && ['tracking', 'content'].includes(row.path.split('.')[0]!),
  );

  test('keeps the unit when it is replaced with a literal, and so do its dependents', () => {
    expect(unitRows.length).toBeGreaterThan(0);
    for (const row of unitRows) {
      const detached = proposeDetach(draft, row, light, 'shared');
      expect(detached).toMatchObject({ ok: true });
      if (!detached.ok) continue;
      // No CSS value moves, on the token or on anything that reads it.
      expect(detached.impact.changed.map((item) => [item.path, item.after])).toEqual(
        detached.impact.changed.map((item) => [item.path, item.before]),
      );
    }
  });

  test('keeps the unit in the exported stylesheet, with the reading tokens beside it', async () => {
    // The edit "Replace with literal" writes: the bare number, with no recipe.
    const row = catalogueRows.find((candidate) => candidate.path === 'tracking.tight')!;
    const built = buildEdit(row, draft.envelope, light, 'shared', '-0.01');
    if (!built.ok) throw new Error(built.message);
    const applied = applyEdit(draft, built.edit);
    if (!applied.ok) throw new Error('the literal edit was rejected');
    const plan = planExports(await takeExportSnapshot(applied.draft, evaluator), true);
    const css = plan.artifacts.find((artifact) => artifact.kind === 'css')!.files[0]!.text;
    expect(css).toContain('--cinder-tracking-tight: -0.01em;');
    expect(css).toContain('--cinder-reading-measure: 52ch;');
    expect(css).toContain('--cinder-reading-body-font-size:');
  });

  test('keeps the unit when a new number is typed', () => {
    const row = catalogueRows.find((candidate) => candidate.path === 'tracking.tight')!;
    const built = buildEdit(row, draft.envelope, light, 'shared', '-0.05');
    expect(built).toMatchObject({ ok: true });
    if (!built.ok) return;
    const impact = computeImpact(draft, row.path, [built.edit]);
    expect(impact).toMatchObject({ ok: true });
    if (!impact.ok) return;
    const follower = impact.changed.find(
      (item) => item.path === 'type-role.reading.heading-2.letter-spacing',
    );
    expect(follower?.after).toBe('-0.05em');
    expect(impact.changed.find((item) => item.path === row.path)?.after).toBe('-0.05em');
  });
});

describe('reading roles in the theme builder', () => {
  test('lists a size, line height, weight and letter spacing per role, and one measure', () => {
    const roles = ['body', 'small', 'code', 'heading-1', 'heading-2', 'heading-3', 'heading-4'];
    const expected = roles.flatMap((role) =>
      ['font-size', 'line-height', 'font-weight', 'letter-spacing'].map(
        (property) => `--cinder-reading-${role}-${property}`,
      ),
    );
    expect(rows.map((row) => row.cssProperty).toSorted()).toEqual(
      [...expected, '--cinder-reading-measure'].toSorted(),
    );
  });

  test('applies an edit to each one', () => {
    for (const row of rows) {
      const { text, css } = typed(row);
      const built = buildEdit(row, draft.envelope, light, 'shared', text);
      expect(built).toMatchObject({ ok: true });
      if (!built.ok) continue;
      const impact = computeImpact(draft, row.path, [built.edit]);
      expect(impact).toMatchObject({ ok: true });
      if (!impact.ok) continue;
      const own = impact.changed.find(
        (item) => item.path === row.path && item.context.includes('light'),
      );
      expect({ property: row.cssProperty, after: own?.after }).toEqual({
        property: row.cssProperty,
        after: css,
      });
    }
  });
});
