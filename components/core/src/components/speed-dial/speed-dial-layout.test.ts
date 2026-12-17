/**
 * A SpeedDial never widens the page. happy-dom has no layout engine, so these pin the CSS that
 * keeps a closed dial out of layout and a long action label inside its cap.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./speed-dial.css', import.meta.url), 'utf8');

describe('SpeedDial layout', () => {
  test('a closed actions surface that is not playing its exit takes no layout', () => {
    const closed = declarationsFor(
      css,
      '.cinder-speed-dial__actions:not([data-cinder-open]):not([data-cinder-closing])',
    );
    expect(closed.get('display')).toBe('none');
  });

  test('a long unbroken action label wraps inside its cap instead of running out of the surface', () => {
    const label = declarationsFor(css, '.cinder-speed-dial-action__label');
    expect(label.get('max-inline-size')).toBe('12rem');
    expect(label.get('overflow-wrap')).toBe('anywhere');
    expect(label.has('white-space')).toBe(false);
  });
});

describe('SpeedDial vertical rows', () => {
  test('a vertical action row keeps its circle in the middle column whatever side its label takes', () => {
    expect(css).toContain('grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)');
    const start = declarationsFor(
      css,
      ".cinder-speed-dial__actions[data-cinder-direction='up'] .cinder-speed-dial-action[data-cinder-label-placement='start'] .cinder-speed-dial-action__label",
    );
    expect(start.get('grid-column')).toBe('1');
    const circle = declarationsFor(
      css,
      ".cinder-speed-dial__actions[data-cinder-direction='up'] .cinder-speed-dial-action > button",
    );
    expect(circle.get('grid-column')).toBe('2');
  });
});

describe('SpeedDial open surface and disabled rows', () => {
  test('the actions surface pads its contents a step inside its edge', () => {
    expect(declarationsFor(css, '.cinder-speed-dial__actions').get('padding')).toBe(
      'var(--cinder-space-2)',
    );
  });

  test('a disabled action dims its label text but keeps the chip face so the row stays findable', () => {
    const label = declarationsFor(
      css,
      '.cinder-speed-dial-action[data-cinder-disabled] .cinder-speed-dial-action__label',
    );
    expect(label.get('color')).toBe('var(--cinder-text-muted)');
    expect(label.has('background')).toBe(false);
  });
});
