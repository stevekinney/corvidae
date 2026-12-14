/**
 * COR-2303: disabled text stays legible. WCAG exempts an inactive control from the text floor, but
 * a disabled Button, Link or NavigationItem still has to be readable, so Cinder holds its own floor
 * of 4.5:1 for `--cinder-text-disabled` on every surface in every theme context. A disabled control
 * is painted with that colour directly (never an opacity fade, see `disabled-opacity.test.ts`), so
 * the measured ratio is the ratio on screen.
 */

import { describe, expect, it } from 'bun:test';

import {
  CINDER_BASE,
  CONTRAST_PAIRINGS,
  evaluateThemeProperties,
  measurePairing,
} from '../tokens/runtime/index.ts';

const DISABLED_TEXT_FLOOR = 4.5;

const evaluation = evaluateThemeProperties({
  revision: 1,
  resolver: CINDER_BASE.resolver,
  documents: CINDER_BASE.documents,
});
if (!evaluation.ok) throw new Error('The shipped Cinder base does not evaluate.');

const disabledText = CONTRAST_PAIRINGS.filter((pairing) => pairing.id.startsWith('disabled:text:'));

// A disabled field draws its own fill, edge and text. In dark they were grey on grey (text 4.0:1 on
// the fill, an edge of 1.1 to 2.3:1), so each is held to a floor here: the words 4.5:1 on the
// control's own fill, and the edge 3:1 against every surface the control can stand on.
const DISABLED_EDGE_FLOOR = 3;

function pairingOf(id: string, foreground: string, background: string) {
  return {
    id,
    group: 'disabled',
    classification: 'disabled',
    scope: 'wcag',
    criterion: null,
    foreground,
    background,
    description: id,
  } as const;
}

describe('disabled control contrast', () => {
  for (const context of evaluation.contexts) {
    const properties = evaluation.properties[context.id]!;
    const theme = context.theme === 'dark' ? 'dark' : 'light';

    it(`${context.id}: disabled text is at least ${DISABLED_TEXT_FLOOR}:1 on the disabled fill`, () => {
      const measurement = measurePairing(
        pairingOf(
          'disabled:control-text',
          '--cinder-text-disabled',
          '--cinder-control-background-disabled',
        ),
        properties,
        { theme },
      );
      expect(measurement.status).toBe('measured');
      if (measurement.status !== 'measured') return;
      expect(measurement.ratio).toBeGreaterThanOrEqual(DISABLED_TEXT_FLOOR);
    });

    // Light keeps its quiet structural edge: a disabled light field is told apart by its inset fill.
    if (theme !== 'dark') continue;
    it(`${context.id}: the disabled edge is at least ${DISABLED_EDGE_FLOOR}:1 on every surface`, () => {
      for (const surface of [
        '--cinder-surface',
        '--cinder-surface-canvas',
        '--cinder-surface-inset',
        '--cinder-surface-raised',
      ]) {
        const measurement = measurePairing(
          pairingOf('disabled:control-edge', '--cinder-control-border-disabled', surface),
          properties,
          { theme },
        );
        expect(measurement.status, surface).toBe('measured');
        if (measurement.status !== 'measured') continue;
        expect(measurement.ratio, surface).toBeGreaterThanOrEqual(DISABLED_EDGE_FLOOR);
      }
    });
  }
});

describe('disabled text contrast', () => {
  it('has a pairing on every surface', () => {
    expect(disabledText.map((pairing) => pairing.background).sort()).toEqual([
      '--cinder-surface',
      '--cinder-surface-canvas',
      '--cinder-surface-inset',
      '--cinder-surface-raised',
    ]);
  });

  for (const context of evaluation.contexts) {
    const properties = evaluation.properties[context.id]!;
    const theme = context.theme === 'dark' ? 'dark' : 'light';

    it(`${context.id}: --cinder-text-disabled is at least ${DISABLED_TEXT_FLOOR}:1 on every surface`, () => {
      for (const pairing of disabledText) {
        const measurement = measurePairing(pairing, properties, { theme });
        expect(measurement.status, pairing.id).toBe('measured');
        if (measurement.status !== 'measured') continue;
        expect(measurement.ratio, pairing.id).toBeGreaterThanOrEqual(DISABLED_TEXT_FLOOR);
      }
    });
  }
});
