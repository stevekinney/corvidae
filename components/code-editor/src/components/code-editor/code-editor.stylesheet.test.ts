/**
 * What happy-dom cannot lay out, read from the sources: the editor theme CodeMirror injects and
 * the frame's stylesheet.
 */
import { expect, test } from 'bun:test';

const runtime = await Bun.file(new URL('./code-editor-runtime.ts', import.meta.url)).text();
const css = await Bun.file(new URL('./code-editor.css', import.meta.url)).text();

test('the scroller paints edge shadows and a disabled gutter takes the frame surface', () => {
  // A layer above the content, so a marked line's tint cannot cover a shadow.
  expect(runtime).toContain('[`.${classPrefix}__cue`]');
  expect(runtime).toContain("const edgeShadow = 'var(--cinder-scroll-shadow-color)'");
  expect(runtime).toContain('var(--_${classPrefix}-gutter, var(--cinder-surface-raised))');
  expect(css).toMatch(/--_cinder-code-editor-gutter: var\(--cinder-control-background-disabled\)/);
});

test("a focused invalid frame takes the danger ring, and a disabled one Textarea's edge", () => {
  expect(css).toMatch(/--invalid:has\(\.cm-focused\)[\s\S]*?var\(--cinder-status-danger-solid\)/);
  expect(css).toMatch(/--disabled \{\s*border-color: var\(--cinder-control-border-disabled\)/);
});

test('the component keeps a native textarea as the form control', async () => {
  const component = await Bun.file(new URL('./code-editor.svelte', import.meta.url)).text();
  expect(component).toContain('<textarea');
});
