import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(
    new URL(
      `../../../../examples/src/components/popover/examples/${name}.example.svelte`,
      import.meta.url,
    ),
  ).text();

describe('Popover examples', () => {
  test('the transformed-ancestor example stays inside a narrow page and triggers with a Button', async () => {
    const source = await read('transformed-ancestor');
    expect(source).toContain('width: min(28rem, 100%)');
    expect(source).toContain('padding-inline-end');
    expect(source).toContain('<Button');
    expect(source).not.toContain('<button');
  });

  // A grid track is as wide as its widest item's min-content, and a percentage-width scroller
  // contributes its 48rem content. `width: min(28rem, 100%)` alone therefore left the page 874px
  // wide at 375px; the track must be allowed to shrink below its content.
  test('the transformed-ancestor example lets its grid track shrink below the 48rem content', async () => {
    const source = await read('transformed-ancestor');
    expect(source).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(source).toContain('min-width: 0; transform:');
    expect(source).not.toContain('1px solid');
  });

  test('the transformed-ancestor example draws one frame, reads as documentation and keeps its trigger inside a phone-width scroller', async () => {
    const source = await read('transformed-ancestor');
    // Only the scroller is framed: a framed shell around a framed scroller was a box in a box.
    expect(source.match(/border: var\(--cinder-border-width\) solid/g)).toHaveLength(1);
    expect(source).not.toContain('fixture');
    expect(source).not.toMatch(/padding-left: 1[0-9]rem/);
  });

  test('the tooltip-over-popover example keeps its tooltip trigger as wide as the trigger and clear of other triggers', async () => {
    const source = await read('tooltip-over-popover');
    expect(source).toContain('align-items: flex-start; gap: var(--cinder-space-2)');
    expect(source).toContain('padding: 4rem 4rem 14rem');
  });

  test('a docked popover sheet is lifted off the page by an upward shadow', async () => {
    const css = await Bun.file(
      new URL('../../../../popover/src/components/popover/popover.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\[data-cinder-sheet='docked'\] \{[^}]*box-shadow:\s*0 -0\.5rem 1\.5rem -0\.25rem/s,
    );
  });
});
