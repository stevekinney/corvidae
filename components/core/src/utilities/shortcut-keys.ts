/**
 * How a shortcut key written as a name token is drawn and spoken. `mod` is the platform's main
 * modifier (Command on Apple platforms, Control elsewhere) and the four arrow names draw the arrow
 * glyph. Any other string is a literal key, drawn and spoken exactly as written.
 */
export type ShortcutKeyToken = 'mod' | 'left' | 'right' | 'up' | 'down';

/** The glyph drawn in the key chip and the words a screen reader speaks for one key. */
export type ResolvedShortcutKey = {
  /** What the chip shows. */
  glyph: string;
  /** What assistive technology says for the key. */
  spoken: string;
};

const ARROWS: Readonly<Record<'left' | 'right' | 'up' | 'down', ResolvedShortcutKey>> = {
  left: { glyph: '←', spoken: 'Left arrow' },
  right: { glyph: '→', spoken: 'Right arrow' },
  up: { glyph: '↑', spoken: 'Up arrow' },
  down: { glyph: '↓', spoken: 'Down arrow' },
};

/**
 * Whether the page runs on an Apple platform. `navigator.platform` is deprecated, so the modern
 * `userAgentData.platform` wins where the browser has it. Without a `navigator` (server rendering)
 * the answer is false, so server markup and the first client render agree.
 */
export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const withUserAgentData = navigator as Navigator & { userAgentData?: { platform?: string } };
  const modern = withUserAgentData.userAgentData?.platform;
  const platform = typeof modern === 'string' && modern.length > 0 ? modern : navigator.platform;
  return /Mac|iPhone|iPad|iPod/.test(platform ?? '');
}

/** Resolve one key: a name token to its platform glyph and spoken name, any other string as written. */
export function resolveShortcutKey(key: string, apple: boolean): ResolvedShortcutKey {
  if (key === 'mod') {
    return apple ? { glyph: '⌘', spoken: 'Command' } : { glyph: 'Ctrl', spoken: 'Control' };
  }
  if (Object.hasOwn(ARROWS, key)) return ARROWS[key as keyof typeof ARROWS];
  return { glyph: key, spoken: key };
}
