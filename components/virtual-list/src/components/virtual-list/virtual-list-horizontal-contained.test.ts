import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const stylesheet = readFileSync(new URL('./virtual-list.css', import.meta.url), 'utf8');

describe('VirtualList horizontal host', () => {
  test('never outgrows its container, so a 480px list on a phone scrolls inside itself', () => {
    const start = stylesheet.indexOf(
      ".cinder-virtual-list[data-cinder-orientation='horizontal'] {",
    );
    expect(start).toBeGreaterThan(-1);
    const rule = stylesheet.slice(start, stylesheet.indexOf('}', start));
    expect(rule).toContain('max-inline-size: 100%');
  });
});
