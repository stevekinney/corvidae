import { readCopySource } from '@lostgradient/code-block/components/code-block/code-block-copy-source.ts';
import { COPIED_MESSAGE } from '@lostgradient/copy-button/components/copy-button/copy-messages.ts';
import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';

import { createCopyControl, type CopyControl } from './copy-control.ts';

/** Fills each copyable block's empty place with the button hydration would have drawn there. */
export function addCodeCopy(blocks: Element[]): () => void {
  const added: CopyControl[] = [];
  for (const block of blocks) {
    const slot = block.querySelector(':scope > * > .cinder-code-block__copy-slot');
    // Hydration, or an earlier call, has filled it.
    if (!slot || slot.querySelector('button:not([data-cinder-enhance="image"])')) continue;
    const control = createCopyControl({
      kind: 'code',
      label: slot.getAttribute('data-cinder-copy-label') ?? 'Copy code',
      className: 'cinder-code-block__copy',
      // What `CodeBlock` passes its `CopyButton`.
      copiedMessage: `Code ${COPIED_MESSAGE.toLowerCase()}`,
      copy: () => copyToClipboard(readCopySource(block)),
    });
    slot.prepend(...control.nodes);
    added.push(control);
  }
  return () => {
    for (const control of added) control.remove();
  };
}
