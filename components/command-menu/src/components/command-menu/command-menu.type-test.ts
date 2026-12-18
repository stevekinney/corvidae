import type { Snippet } from 'svelte';

import type { CommandMenuCaretSource, CommandMenuProps } from './command-menu.types.ts';

declare const items: Snippet<[{ query: string }]>;
declare const field: HTMLTextAreaElement;
declare const caretSource: CommandMenuCaretSource;
declare function acceptProps(props: CommandMenuProps): void;

acceptProps({ anchor: field, items, onComplete: () => {} });
acceptProps({ anchor: field, items, caretIndex: 3 });
acceptProps({ anchor: caretSource, items });
acceptProps({ anchor: null, items });

// Inline ghost-text completion is a text field feature: a caret source cannot draw it.
// @ts-expect-error - onComplete is not accepted together with a caret source anchor
acceptProps({ anchor: caretSource, items, onComplete: () => {} });

// A caret source has no text value to derive a caret offset from.
// @ts-expect-error - caretIndex is not accepted together with a caret source anchor
acceptProps({ anchor: caretSource, items, caretIndex: 3 });
