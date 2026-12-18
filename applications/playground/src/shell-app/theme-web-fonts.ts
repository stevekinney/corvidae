/**
 * Web fonts from Google Fonts (UX audit B9; owner decision 2026-12-17, "Google Fonts only"). A
 * family this device lacks can be loaded from Google Fonts by name. The families a theme loads
 * are kept with the theme in this browser, under their own storage key and outside the theme's
 * token source, so an exported or imported theme file never carries them and an imported theme
 * never fetches a font until someone chooses Load. Export adds one `@import` line per family to
 * the CSS file.
 *
 * Only Google's two hosts are ever contacted (the site's policy allows no other), and only for a
 * family name made of letters, digits and spaces, so a name can never become a different URL.
 */

/** Google's family names: letters, digits and single spaces, starting with a letter or digit. */
const FAMILY_NAME = /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/;
const MOST_FAMILIES = 8;
const MOST_NAME_LENGTH = 64;
const STORAGE_PREFIX = 'cinder-theme-builder:web-fonts:';
const LINK_ATTRIBUTE = 'data-web-font';
/** Where a link keeps how its family settled, so a later sync can say so again. */
const STATE_ATTRIBUTE = 'data-web-font-state';

const GOOGLE_FONTS_STYLESHEET_ORIGIN = 'https://fonts.googleapis.com';

export function isGoogleFamilyName(family: string): boolean {
  return family.length <= MOST_NAME_LENGTH && FAMILY_NAME.test(family);
}

/** The stylesheet that serves `family` at the four weights Cinder uses. */
function googleFontsHref(family: string): string {
  return `${GOOGLE_FONTS_STYLESHEET_ORIGIN}/css2?family=${family.replaceAll(' ', '+')}:wght@400;500;600;700&display=swap`;
}

/** The valid, distinct families of `value`, in order, at most eight. */
export function webFontList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const families: string[] = [];
  for (const family of value) {
    if (typeof family !== 'string' || !isGoogleFamilyName(family)) continue;
    const key = family.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    families.push(family);
    if (families.length === MOST_FAMILIES) break;
  }
  return families;
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function store(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The families a theme loads from Google Fonts, as stored in this browser. */
export function readWebFonts(themeId: string, storage = store()): string[] {
  if (storage === null) return [];
  try {
    const text = storage.getItem(STORAGE_PREFIX + themeId);
    return text === null ? [] : webFontList(JSON.parse(text));
  } catch {
    return [];
  }
}

/** Keep `families` for a theme; an empty list removes the record. Returns what was kept. */
export function writeWebFonts(
  themeId: string,
  families: readonly string[],
  storage = store(),
): string[] {
  const kept = webFontList(families);
  if (storage === null) return kept;
  try {
    if (kept.length === 0) storage.removeItem(STORAGE_PREFIX + themeId);
    else storage.setItem(STORAGE_PREFIX + themeId, JSON.stringify(kept));
  } catch {
    // Storage is full or refused: the fonts still load for this visit.
  }
  return kept;
}

export type WebFontState = 'loading' | 'loaded' | 'failed';

/**
 * Make `document` load exactly `families` from Google Fonts: a stylesheet link per family, added
 * or removed to match. `onState` hears each family's outcome once its stylesheet settles, and, for
 * a link this sync keeps, how it already stands: opening another theme with the same family keeps
 * its link, and a listener that heard nothing would wait on it forever.
 */
export function syncWebFontLinks(
  document: Document,
  families: readonly string[],
  onState?: (family: string, state: WebFontState) => void,
): void {
  const wanted = new Set(webFontList(families));
  for (const link of document.head.querySelectorAll<HTMLLinkElement>(`link[${LINK_ATTRIBUTE}]`)) {
    const family = link.getAttribute(LINK_ATTRIBUTE) ?? '';
    if (!wanted.has(family)) {
      link.remove();
      continue;
    }
    wanted.delete(family);
    const state = link.getAttribute(STATE_ATTRIBUTE);
    onState?.(family, state === 'loaded' || state === 'failed' ? state : 'loading');
  }
  for (const family of wanted) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = googleFontsHref(family);
    link.setAttribute(LINK_ATTRIBUTE, family);
    const settle = (state: WebFontState): void => {
      link.setAttribute(STATE_ATTRIBUTE, state);
      onState?.(family, state);
    };
    link.addEventListener('load', () => {
      // The stylesheet only declares the faces; ask for one so the family is drawn at once.
      void document.fonts
        ?.load(`16px "${family}"`)
        .then((faces) => settle(faces.length > 0 ? 'loaded' : 'failed'))
        .catch(() => settle('failed'));
    });
    link.addEventListener('error', () => settle('failed'));
    settle('loading');
    document.head.append(link);
  }
}

/** The CSS file's first lines: one `@import` per family the theme loads. */
export function webFontImports(families: readonly string[]): string {
  return webFontList(families)
    .map((family) => `@import url("${googleFontsHref(family)}");\n`)
    .join('');
}
