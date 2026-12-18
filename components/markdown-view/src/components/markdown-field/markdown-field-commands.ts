/** The text and selection a formatting command acts on and produces. */
export type MarkdownEditState = {
  value: string;
  selectionStart: number;
  selectionEnd: number;
};

/** The formatting commands the toolbar offers. */
export type MarkdownCommand = 'bold' | 'italic' | 'link' | 'list';

function wrapSelection(
  state: MarkdownEditState,
  marker: string,
  placeholder: string,
): MarkdownEditState {
  const { value, selectionStart, selectionEnd } = state;
  const selected = value.slice(selectionStart, selectionEnd);
  const before = value.slice(0, selectionStart);
  const after = value.slice(selectionEnd);
  const alreadyWrapped = before.endsWith(marker) && after.startsWith(marker) && selected.length > 0;
  if (alreadyWrapped) {
    return {
      value: before.slice(0, -marker.length) + selected + after.slice(marker.length),
      selectionStart: selectionStart - marker.length,
      selectionEnd: selectionEnd - marker.length,
    };
  }
  const inner = selected.length > 0 ? selected : placeholder;
  return {
    value: `${before}${marker}${inner}${marker}${after}`,
    selectionStart: selectionStart + marker.length,
    selectionEnd: selectionStart + marker.length + inner.length,
  };
}

function insertLink(state: MarkdownEditState): MarkdownEditState {
  const { value, selectionStart, selectionEnd } = state;
  const selected = value.slice(selectionStart, selectionEnd);
  const text = selected.length > 0 ? selected : 'link text';
  const url = 'https://';
  const next = `${value.slice(0, selectionStart)}[${text}](${url})${value.slice(selectionEnd)}`;
  // Select the placeholder URL so typing replaces it.
  const urlStart = selectionStart + text.length + 3;
  return { value: next, selectionStart: urlStart, selectionEnd: urlStart + url.length };
}

function toggleList(state: MarkdownEditState): MarkdownEditState {
  const { value, selectionStart, selectionEnd } = state;
  const blockStart = value.lastIndexOf('\n', selectionStart - 1) + 1;
  // A selection that ends just after a newline excludes the next line, so search from its last character.
  const lastSelected = selectionEnd > selectionStart ? selectionEnd - 1 : selectionEnd;
  const newlineAfter = value.indexOf('\n', lastSelected);
  const blockEnd = newlineAfter === -1 ? value.length : newlineAfter;
  const lines = value.slice(blockStart, blockEnd).split('\n');
  const everyLineIsListed = lines.every((line) => line.startsWith('- '));
  const nextLines = everyLineIsListed
    ? lines.map((line) => line.slice(2))
    : lines.map((line) => (line.startsWith('- ') ? line : `- ${line}`));
  const block = nextLines.join('\n');
  return {
    value: value.slice(0, blockStart) + block + value.slice(blockEnd),
    selectionStart: blockStart,
    selectionEnd: blockStart + block.length,
  };
}

/** Applies a toolbar command to the text and selection, returning the new text and selection. */
export function applyMarkdownCommand(
  command: MarkdownCommand,
  state: MarkdownEditState,
): MarkdownEditState {
  switch (command) {
    case 'bold':
      return wrapSelection(state, '**', 'bold text');
    case 'italic':
      return wrapSelection(state, '_', 'italic text');
    case 'link':
      return insertLink(state);
    case 'list':
      return toggleList(state);
  }
}
