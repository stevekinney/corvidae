/** A formatting command from a shortcut or a toolbar button. */
export type ChatComposerFormat = 'bold' | 'italic' | 'code' | 'link' | 'list';

/** What a custom composer toolbar receives. */
export type ChatComposerToolbarContext = {
  /** Applies a formatting command to the composer's selection, as its shortcut would. */
  format: (format: ChatComposerFormat) => void;
};

const SHORTCUT_FORMATS: Readonly<Record<string, ChatComposerFormat>> = {
  b: 'bold',
  i: 'italic',
  e: 'code',
};

/**
 * The format a keydown asks for: Cmd or Ctrl with B, I, or E, or with Shift and K for a link, and
 * nothing else held. The link is Shift plus K, never K alone, because Cmd or Ctrl with K is the
 * application's search and has to reach it from inside the composer (design row 03e).
 */
export function composerShortcutFormat(event: KeyboardEvent): ChatComposerFormat | undefined {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === 'k' ? 'link' : undefined;
  return Object.hasOwn(SHORTCUT_FORMATS, key) ? SHORTCUT_FORMATS[key] : undefined;
}
