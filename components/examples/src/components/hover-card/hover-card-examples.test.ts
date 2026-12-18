import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(
    new URL(
      `../../../../examples/src/components/hover-card/examples/${name}.example.svelte`,
      import.meta.url,
    ),
  ).text();

describe('HoverCard examples', () => {
  test('a trigger button has a visible face, and a row of controls wraps instead of scrolling the page', async () => {
    for (const name of ['basic', 'controlled', 'delays', 'instant-reopen', 'arrow-surface-probe']) {
      expect(await read(name), name).not.toContain('variant="ghost"');
    }
    for (const name of ['controlled', 'arrow-surface-probe']) {
      expect(await read(name), name).toContain('flex-wrap: wrap');
    }
  });
});

describe('HoverCard round-two fixes', () => {
  // A hover card's trigger is a reference (a name, an issue id), so it reads as a link, not as a
  // filled action button.
  test('every example trigger is a link-styled Button, and no control is a bare "Show" or "Hide"', async () => {
    for (const name of ['basic', 'controlled', 'delays', 'instant-reopen', 'arrow-surface-probe']) {
      const source = await read(name);
      expect(source, name).toContain('variant="link"');
      expect(source, name).not.toContain('variant="soft"');
      expect(source, name).not.toMatch(/>(Show|Hide)</);
    }
  });

  // Round three: a card mounted open stayed open under every other state, so two floating cards
  // showed at once and the card covered the next link at 375px.
  // Round four: a preview that starts closed shows no card and no arrow, so both open-state
  // examples start open and reserve room below the row so the card covers no sibling.
  test('the arrow and controlled examples start open and reserve room below the row', async () => {
    const controlled = await read('controlled');
    expect(controlled).toContain('let open = $state(true)');
    expect(controlled).toContain('padding-block-end');
    const source = await read('arrow-surface-probe');
    expect(source).toContain('let open = $state(true)');
    expect(source).toContain('padding-block-end');
    expect(source).not.toContain('padding-block-start');
  });

  test('the controlled example draws the arrow, so a card shifted off its trigger shows its owner', async () => {
    expect(await read('controlled')).toContain('<HoverCard bind:open arrowVisible>');
  });

  test('the card is as wide as its content up to the cap, so its text wraps at the card width', async () => {
    const css = await Bun.file(
      new URL('../../../../hover-card/src/components/hover-card/hover-card.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-hover-card \{[^}]*width: max-content;[^}]*max-width: min\(20rem/s,
    );
  });
});
