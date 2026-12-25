import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const stylesheet = readFileSync(new URL('./autocomplete.css', import.meta.url), 'utf8');
const sharedRows = readFileSync(
  new URL(import.meta.resolve('@lostgradient/foundation/components/_row-item.css')),
  'utf8',
);

describe('Autocomplete suggestion rows', () => {
  test('the panel mirrors its scrollbar gutter, so a list that does not scroll centres the active row', () => {
    const rule = /\.cinder-autocomplete__panel\s*\{([^}]*)\}/.exec(stylesheet);
    expect(rule?.[1]).toContain('scrollbar-gutter: stable both-edges');
  });

  test('the active row is a fill with no ring, so it is not a box inside the floating surface', () => {
    const rule =
      /\.cinder-autocomplete__option\.cinder-_option-row\[data-cinder-active\]\s*\{([^}]*)\}/.exec(
        stylesheet,
      );
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toMatch(/box-shadow:\s*none/);
  });

  test('the active row also carries an accent bar on its inline start, the cue that shows in dark', () => {
    const rule =
      /\.cinder-autocomplete__option\.cinder-_option-row\[data-cinder-active\]:not\(\s*\.cinder-autocomplete__status\s*\)::before\s*\{([^}]*)\}/.exec(
        stylesheet,
      );
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toContain('inset-block: 0');
    expect(rule?.[1]).not.toContain('border-radius');
    expect(rule?.[1]).toContain('margin-inline-end: auto');
    expect(rule?.[1]).toContain('background: var(--cinder-accent-solid)');
  });

  test('the shared row keeps its fill and its ring for every other list, and its forced-colours cursor', () => {
    expect(sharedRows).toMatch(
      /\.cinder-_option-row\[data-cinder-active\]\s*\{\s*box-shadow:\s*inset 0 0 0 var\(--cinder-ring-width\) var\(--cinder-ring-color\)/,
    );
    expect(sharedRows).toMatch(/outline:\s*1px solid Highlight/);
  });

  test('the popover keeps its own edge, which this stylesheet does not heavy up', () => {
    expect(stylesheet).not.toMatch(/__panel[^{]*\{[^}]*border/);
  });
});
