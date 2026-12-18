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

  test('keeps every view label and the change counts on a narrow bar, and drops the divider when the diff mode control folds away', () => {
    // Round three: icon-only tabs and hidden counts at phone width.
    expect(controls).not.toContain("[aria-selected='true']) .controls-view-mode-label");
    const narrow = controls.slice(controls.indexOf('@container (max-width: 24rem)'));
    const block = narrow.slice(0, narrow.indexOf('\n  }\n') + 4);
    expect(block).not.toContain('.controls-diff-statistics');
    expect(block).not.toContain('clip: rect');
    expect(controls).toContain('.controls-diff-mode-separator');
  });

  test('the stacked sidebar is full width in the unlayered scoped rule too, which outranks the layered one', async () => {
    const sidebar = await Bun.file(new URL('./comment-sidebar.svelte', import.meta.url)).text();
    const query = sidebar.slice(sidebar.indexOf('@container (max-width: 640px)'));
    expect(query.slice(0, query.indexOf('\n  }\n'))).toContain('width: 100%;');
  });
});

describe('the diff mode control and the copy menu (round three)', () => {
  test('the diff mode control takes the leading group room instead of collapsing to a sliver', () => {
    const rule = /\.controls-diff-mode \{[^}]*\}/.exec(controls)?.[0] ?? '';
    expect(rule).toContain('flex: 1 1 auto;');
    expect(controls).toMatch(
      /\.controls-diff-mode :global\(\.controls-diff-toolbar\) \{[^}]*flex: 1 1 auto;/,
    );
  });

  test('the copy trigger shows its caret so it reads as a menu', async () => {
    const source = await Bun.file(new URL('./export-actions.svelte', import.meta.url)).text();
    expect(source).not.toContain('caretVisible={false}');
  });
});

test('the card draws the only border around the diff body, whatever panel wraps the viewer', () => {
  expect(stylesheet).toContain('.review-editor-main .diff-viewer {');
  expect(stylesheet).not.toContain('.review-editor-main > .diff-viewer');
});
