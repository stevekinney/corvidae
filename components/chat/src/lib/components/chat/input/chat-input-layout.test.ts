import { describe, expect, test } from 'bun:test';

const chatInputPath = new URL('./chat-input.svelte', import.meta.url);

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

function cssBlocks(source: string, selector: string): string[] {
  const blocks: string[] = [];
  let searchStart = 0;

  while (searchStart < source.length) {
    const selectorIndex = source.indexOf(selector, searchStart);
    if (selectorIndex === -1) break;

    const openingBraceIndex = source.indexOf('{', selectorIndex);
    expect(openingBraceIndex, `Missing CSS block for selector: ${selector}`).toBeGreaterThanOrEqual(
      0,
    );

    let closed = false;
    let depth = 0;
    for (let index = openingBraceIndex; index < source.length; index++) {
      const character = source[index];
      if (character === '{') depth++;
      if (character === '}') depth--;
      if (depth === 0) {
        blocks.push(source.slice(openingBraceIndex + 1, index));
        searchStart = index + 1;
        closed = true;
        break;
      }
    }

    if (!closed) {
      throw new Error(`Unclosed CSS block for selector: ${selector}`);
    }
  }

  expect(blocks.length, `Missing CSS selector: ${selector}`).toBeGreaterThan(0);
  return blocks;
}

function expectDeclaration(block: string, property: string, value: string): void {
  const escapedValue = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declaration = new RegExp(`${property}\\s*:\\s*${escapedValue}\\s*;`);
  expect(block).toMatch(declaration);
}

describe('ChatInput layout CSS', () => {
  test('gives the editor and its placeholder the same non-zero tokenized horizontal padding', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    const editorBlocks = cssBlocks(chatInputSource, '.chat-input-placeholder {');

    expectDeclaration(
      editorBlocks.find((block) => block.includes('padding-inline:')) ?? '',
      'padding-inline',
      'var(--cinder-space-3)',
    );
  });

  test('keeps the composer height compact, with no MarkdownEditor card around the editor', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());

    const chatContainerBlock =
      cssBlocks(chatInputSource, '.chat-input-editor-container').find((block) =>
        block.includes('min-block-size'),
      ) ?? '';
    // The row is as tall as Send, a compact painted button, never the 44px hit area.
    expectDeclaration(chatContainerBlock, 'min-block-size', 'var(--_chat-input-row-height)');
    expect(chatInputSource).not.toContain('--editor-min-height');
    // The composer mounts the editor engine bare: MarkdownEditor's card would be a box in the box.
    expect(chatInputSource).not.toContain('MarkdownEditor');
  });

  test('keeps the attachment strip a content-sized row that wraps and never clips a chip', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    expect(chatInputSource).not.toContain('data-expanded');
    const base = cssBlocks(chatInputSource, '.chat-input-attachments {')[0] ?? '';
    expectDeclaration(base, 'flex-flow', 'row wrap');
    expect(base).not.toContain('max-block-size');
    expect(base).not.toContain('overflow');
  });

  test('moves the notice bar actions to a row of their own instead of clipping its words under them', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    // `nowrap` on the reason let a narrow bar run its date under the buttons ("Archived N").
    expect(chatInputSource).not.toMatch(/\.chat-input-blocked-reason \{[^}]*white-space:\s*nowrap/);
    // The glyph and its words keep at least their longest word, so the row wraps before it squeezes.
    const message = cssBlocks(
      chatInputSource,
      '.chat-input-notice .chat-input-blocked-message {',
    )[0];
    expect(message).toBeDefined();
    expectDeclaration(message ?? '', 'min-inline-size', 'min-content');
    // The archived bar asks for its whole line, so its actions leave as soon as both do not fit.
    const archived = cssBlocks(
      chatInputSource,
      ".chat-input-notice[data-chat-composer-status='archived'] .chat-input-blocked-message {",
    )[0];
    expect(archived).toBeDefined();
    expectDeclaration(archived ?? '', 'flex-basis', 'auto');
  });

  test('keeps the editor as tall as Send and centres its first line, trimming only surrounding inset', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    const editor =
      cssBlocks(chatInputSource, '.chat-input-editor :global(.ProseMirror) {')[0] ?? '';
    expectDeclaration(editor, 'min-block-size', 'var(--_chat-input-row-height)');
    const inset =
      cssBlocks(chatInputSource, '.chat-input-placeholder {').find((block) =>
        block.includes('padding-block'),
      ) ?? '';
    expectDeclaration(inset, 'padding-block', 'calc((var(--_chat-input-row-height) - 1lh) / 2)');
    expect(chatInputSource).toMatch(
      /\.chat-input \{[^}]*padding:\s*var\(--cinder-space-0-5, 0\.125rem\) 0;/,
    );
    expect(chatInputSource).toMatch(
      /\.chat-input \{[^}]*gap:\s*var\(--cinder-space-0-5, 0\.125rem\);/,
    );
    expect(chatInputSource).toContain('padding-block-end: var(--cinder-space-0-5, 0.125rem);');
  });

  test('wraps the footer controls of a composer that is folded instead of running under Send', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    const folded = cssBlocks(
      chatInputSource,
      '.chat-input[data-controls-folded] .chat-input-footer-left {',
    )[0];
    expectDeclaration(folded ?? '', 'flex-wrap', 'wrap');
  });

  test('never hides the glyph of the icon-only Send and Stop in a compact composer', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    expect(chatInputSource).not.toMatch(/\.chat-input-send svg\)?\s*\{\s*display:\s*none/);
  });

  test('does not flex-shrink Attach below its compact Cinder face on a fine pointer', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    const attach = cssBlocks(
      chatInputSource,
      '.chat-input-footer-left :global(.chat-input-attach) {',
    ).find((block) => block.includes('flex:'));

    expect(attach).toBeDefined();
    expectDeclaration(attach ?? '', 'flex', '0 0 1.75rem');
  });

  test('holds a composer on its own to the transcript measure, centred', async () => {
    const chatInputSource = stripCssComments(await Bun.file(chatInputPath).text());
    const shell = cssBlocks(chatInputSource, '.chat-input-shell {')[0] ?? '';

    expectDeclaration(shell, 'max-inline-size', 'var(--cinder-chat-message-max-width, 48rem)');
    expectDeclaration(shell, 'margin-inline', 'auto');
  });
});
