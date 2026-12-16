/**
 * Loupe audit round two, 2026-12-16: the soft accent pair (`--cinder-accent-soft-text` on
 * `--cinder-accent-soft-background`) is what a default Button, an unread badge, a selected row and a
 * pressed preset share. The fill is translucent, so the label is measured over each surface the
 * pair can sit on, resting, hovered and pressed, in every theme context. In dark the fill is 24%
 * to 36% of a bright accent, where `--cinder-accent-text` alone falls to about 4.1:1, which is why
 * the pair carries its own label.
 *
 * Catches: a retune of the fill or the label that drops the pair under 4.5:1 on a surface.
 * Review on 2027-03-15: remove if the pair has not moved since.
 */

import { describe, expect, it } from 'bun:test';

import { CINDER_BASE, evaluateThemeProperties, measurePairing } from '../tokens/runtime/index.ts';

const TEXT_FLOOR = 4.5;

const evaluation = evaluateThemeProperties({
  revision: 1,
  resolver: CINDER_BASE.resolver,
  documents: CINDER_BASE.documents,
});
if (!evaluation.ok) throw new Error('The shipped Cinder base does not evaluate.');

const FILLS = [
  '--cinder-accent-soft-background',
  '--cinder-accent-soft-background-hover',
  '--cinder-accent-soft-background-active',
] as const;
const SURFACES = [
  '--cinder-surface',
  '--cinder-surface-raised',
  '--cinder-surface-canvas',
] as const;

describe('the soft accent label is at least 4.5:1 on its fill', () => {
  for (const context of evaluation.contexts) {
    const properties = evaluation.properties[context.id]!;
    const theme = context.theme === 'dark' ? 'dark' : 'light';
    for (const fill of FILLS) {
      for (const surface of SURFACES) {
        it(`${context.id}: --cinder-accent-soft-text on ${fill} over ${surface}`, () => {
          const measurement = measurePairing(
            {
              id: `soft-accent:${fill}:${surface}`,
              group: 'soft-accent',
              classification: 'text',
              scope: 'wcag',
              criterion: null,
              foreground: '--cinder-accent-soft-text',
              background: fill,
              backdrop: surface,
              description: 'soft accent label',
            },
            properties,
            { theme },
          );
          expect(measurement.status).toBe('measured');
          if (measurement.status !== 'measured') return;
          expect(measurement.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        });
      }
    }
  }
});
