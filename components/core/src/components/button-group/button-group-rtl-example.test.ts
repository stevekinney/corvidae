import { expect, test } from 'bun:test';

test('the RTL example names its language so the Arabic label gets an Arabic face', async () => {
  // `dir="rtl"` alone left the browser to guess the script's font. Arabic fell back to a thin
  // face with no bold, which a Loupe reviewer read as an underlined link beside the bold
  // Latin labels (round four).
  const source = await Bun.file(
    new URL(
      '../../../../examples/src/components/button-group/examples/rtl.example.svelte',
      import.meta.url,
    ),
  ).text();
  expect(source).toContain('<div dir="rtl" lang="ar">');
});
