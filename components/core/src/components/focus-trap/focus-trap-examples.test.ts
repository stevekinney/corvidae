import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('FocusTrap examples', () => {
  test('the basic example names its opener as the restore fallback, because Safari does not focus a clicked button', async () => {
    const source = await read('basic');
    expect(source).toContain('restoreFallback="#focus-trap-opener"');
    expect(source).toContain('id="focus-trap-opener"');
  });
});

describe('FocusTrap basic example', () => {
  // The round-one probe pressed Cancel and found focus still on Cancel: neither button in the trap
  // closed it, so the trap never released focus and there was nothing to restore. A trap in an
  // example must have a way out that its own controls take.
  test('both buttons in the trap close it, so focus is released and restored to the opener', async () => {
    const source = await read('basic');
    expect(source).toContain('<Button variant="secondary" onclick={() => (open = false)}>Cancel');
    expect(source).toContain(
      '<Button variant="primary" onclick={() => (open = false)}>Save changes',
    );
  });

  test('says what the trap does before it is opened', async () => {
    expect(await read('basic')).toContain('focus cycles between Cancel and Save changes');
  });
});
