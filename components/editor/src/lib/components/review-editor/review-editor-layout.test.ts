import { describe, expect, test } from 'bun:test';

const stylesheet = await Bun.file(new URL('./review-editor.css', import.meta.url)).text();
const controls = await Bun.file(new URL('./review-editor-controls.svelte', import.meta.url)).text();

/** The text of the first `@container` block, from its opening brace to its matching close. */
function containerBlock(): string {
  const start = stylesheet.indexOf('@container (max-width: 640px) {');
  let depth = 0;
  for (let index = stylesheet.indexOf('{', start); index < stylesheet.length; index += 1) {
    if (stylesheet[index] === '{') depth += 1;
    if (stylesheet[index] === '}') {
      depth -= 1;
      if (depth === 0) return stylesheet.slice(start, index + 1);
    }
  }
  return '';
}

describe('review editor layout', () => {
  test('the narrow rule moves the sidebar and the document, never the container it measures', () => {
    const block = containerBlock();
    expect(block).toContain('> .review-editor-main {\n      grid-column: 1 / -1;');
    expect(block).toContain('> .comment-sidebar {\n      grid-column: 1 / -1;');
    // A container query cannot style its own container: a rule that did, matched nothing and let
    // the sidebar crush the document to 55px at 375.
    expect(block).not.toMatch(/\.review-editor-container:has\(\.comment-sidebar\) \{/);
  });

  test('reserves height only where views can be switched', () => {
    expect(stylesheet).toContain(
      '.review-editor-container[data-view-switching] .review-editor-main',
    );
    expect(stylesheet).not.toMatch(/\n {2}\.review-editor-main \{[^}]*min-height/);
    expect(stylesheet).not.toMatch(/\.review-editor-container \{[^}]*min-height/);
  });

  test('keeps the active view label and drops the divider when the diff mode control folds away', () => {
    expect(controls).toContain("[aria-selected='true']) .controls-view-mode-label");
    expect(controls).toContain('.controls-diff-mode-separator');
  });
});
