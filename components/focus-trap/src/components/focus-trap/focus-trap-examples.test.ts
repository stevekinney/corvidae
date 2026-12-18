import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('FocusTrap examples', () => {
  test('the basic example names its opener as the restore fallback, because Safari does not focus a clicked button', async () => {
    const source = await read('basic');
    // The id carries a per-mount prefix, so two mounts on one page never share it.
    expect(source).toContain('restoreFallback="#{uid}-focus-trap-opener"');
    expect(source).toContain('id="{uid}-focus-trap-opener"');
    expect(source).toContain('const uid = $props.id();');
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

describe('FocusTrap example layout', () => {
  // Round three: the region sat 4px after the opener on one line at 1280, and an active trap looked
  // identical to a plain bordered box.
  test('stacks the region under the opener and marks it as active', async () => {
    const source = await read('basic');
    expect(source).toContain('display: grid; justify-items: start;');
    expect(source).toContain('Focus is trapped here.');
    expect(source).toContain('border: var(--cinder-border-width) solid var(--cinder-ring-color)');
  });
});
