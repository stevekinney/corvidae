import { describe, expect, test } from 'bun:test';

// COR-2443 AC2: the detent bottom sheet COR-2322 shipped has a documented example, and the
// playground shows it from a file of the same name.
const examples = (await Bun.file(
  new URL('../../../../drawer/src/components/drawer/drawer.examples.json', import.meta.url),
).json()) as {
  examples: { id: string; code: string }[];
};

describe('Drawer examples', () => {
  test('a detents example shows the sheet with its count and footer', () => {
    const example = examples.examples.find((candidate) => candidate.id === 'detents');
    expect(example).toBeDefined();
    expect(example!.code).toContain("detents={['peek', 'medium', 'large']}");
    expect(example!.code).toContain('placement="bottom"');
    expect(example!.code).toContain('count=');
    expect(example!.code).toContain('{#snippet footer()}');
  });

  test('the playground shows it, with the same code as the example body', async () => {
    const file = await Bun.file(
      new URL('./examples/detents.example.svelte', import.meta.url),
    ).text();
    const example = examples.examples.find((candidate) => candidate.id === 'detents')!;
    const script = file.slice(file.indexOf('<script lang="ts">\n'));
    expect(script.trim()).toBe(example.code.trim());
  });
});

describe('Drawer basic example', () => {
  test('the opener hugs its label instead of stretching across the column', async () => {
    const source = await Bun.file(
      new URL('./examples/basic.example.svelte', import.meta.url),
    ).text();
    expect(source).toContain('align-items: flex-start');
  });
});

describe('Drawer footer actions', () => {
  // A Button with no variant is a soft, tinted pill: beside an outlined Cancel it reads as the
  // quieter, disabled-looking choice. Every example's confirming action says what it does and is
  // drawn primary.
  test('every example footer draws its confirming action as a primary Button with a specific label', async () => {
    for (const name of ['basic', 'bottom-sheet', 'detents', 'overflowing', 'review-details']) {
      const source = await Bun.file(
        new URL(`./examples/${name}.example.svelte`, import.meta.url),
      ).text();
      const footer = source.slice(source.indexOf('{#snippet footer()}'));
      expect(footer).toContain('variant="primary"');
      expect(footer).not.toMatch(/<Button label="(Confirm|Apply|Done)"/);
    }
  });

  test('the two openers that were both labelled "Open drawer" say what they open', async () => {
    const overflowing = await Bun.file(
      new URL('./examples/overflowing.example.svelte', import.meta.url),
    ).text();
    expect(overflowing).toContain('label="Open filters drawer"');
  });
});
