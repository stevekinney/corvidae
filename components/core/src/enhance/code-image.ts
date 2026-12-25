import { readCopySource } from '@lostgradient/code-block/components/code-block/code-block-copy-source.ts';
import { COPIED_MESSAGE } from '@lostgradient/copy-button/components/copy-button/copy-messages.ts';

import { drawCodeBlock } from './code-block-drawing.ts';
import { createCopyControl, type CopyControl } from './copy-control.ts';

/**
 * Puts a picture of the block on the clipboard, with its source as the text a paste that takes no
 * picture receives. The write starts inside the press, with a promise for the picture, as Safari
 * requires.
 */
async function copyAsImage(block: Element): Promise<boolean> {
  const picture = drawCodeBlock(block);
  // Observed here too, so a refused write leaves no unhandled rejection behind.
  picture.catch(() => {});
  await navigator.clipboard.write([
    new ClipboardItem({
      'image/png': picture,
      'text/plain': new Blob([readCopySource(block)], { type: 'text/plain' }),
    }),
  ]);
  return true;
}

/** Adds "as image" beside each copyable block's Copy. */
export function addCodeImage(blocks: Element[]): () => void {
  const added: CopyControl[] = [];
  for (const block of blocks) {
    const slot = block.querySelector(':scope > * > .cinder-code-block__copy-slot');
    if (!slot || slot.querySelector('button[data-cinder-enhance="image"]')) continue;
    const control = createCopyControl({
      kind: 'image',
      label: `${slot.getAttribute('data-cinder-copy-label') ?? 'Copy code'} as image`,
      className: 'cinder-code-block__copy',
      copiedMessage: COPIED_MESSAGE,
      copy: () => copyAsImage(block),
    });
    slot.append(...control.nodes);
    added.push(control);
  }
  return () => {
    for (const control of added) control.remove();
  };
}
