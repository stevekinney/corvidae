import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();

describe('chat input focus ring', () => {
  test('the shell rings on focus-within for every variant, not only the editor focus', () => {
    // Without :focus-within a composer whose editor is not the focused node (or a host whose
    // markup differs) showed no ring at all.
    expect(source).toMatch(
      /\.chat-input:focus-within,\s*\.chat-input:has\(\.chat-input-editor:focus-within\) \{[^}]*--cinder-ring-width/s,
    );
    expect(source).toMatch(/\.chat-input\[data-ready\]:focus-within,/);
  });
});
