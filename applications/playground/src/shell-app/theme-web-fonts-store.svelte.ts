/**
 * The web fonts the open theme loads from Google Fonts (UX audit B9), shared by the font field
 * and the preview through context. Opening a theme reads its list from this browser; Load and
 * Stop loading write it back. The builder's own document loads the same stylesheets, so the
 * font field can say when a family has arrived; the preview frame is sent the list with every
 * apply and loads them itself.
 */

import { getContext, setContext } from 'svelte';

import {
  isGoogleFamilyName,
  readWebFonts,
  syncWebFontLinks,
  writeWebFonts,
  type WebFontState,
} from './theme-web-fonts.ts';

const CONTEXT = Symbol('theme-web-fonts');

export class ThemeWebFonts {
  /** The families the open theme loads, in the order they were chosen. */
  families = $state.raw<readonly string[]>([]);
  /** How each loaded family's stylesheet settled in the builder. */
  states = $state.raw<Readonly<Record<string, WebFontState>>>({});
  #themeId: string | null = null;

  /**
   * The families the builder has loaded, for the preview: it asks for a family only once it is
   * known to exist, so a name Google does not have is fetched once, here, and not again there.
   */
  get ready(): string[] {
    return this.families.filter((family) => this.states[family] === 'loaded');
  }

  open(themeId: string | null): void {
    if (themeId === this.#themeId) return;
    this.#themeId = themeId;
    this.states = {};
    this.families = themeId === null ? [] : readWebFonts(themeId);
    this.#sync();
  }

  load(family: string): void {
    if (this.#themeId === null || !isGoogleFamilyName(family)) return;
    if (this.families.some((loaded) => loaded.toLowerCase() === family.toLowerCase())) return;
    this.families = writeWebFonts(this.#themeId, [...this.families, family]);
    this.#sync();
  }

  unload(family: string): void {
    if (this.#themeId === null) return;
    this.families = writeWebFonts(
      this.#themeId,
      this.families.filter((loaded) => loaded !== family),
    );
    this.#sync();
  }

  #sync(): void {
    if (typeof document === 'undefined') return;
    const themeId = this.#themeId;
    syncWebFontLinks(document, this.families, (family, state) => {
      this.states = { ...this.states, [family]: state };
      // A family Google does not have stays listed with its reason for this visit, but is not
      // kept: the next visit would only ask again.
      if (state === 'failed' && themeId !== null && themeId === this.#themeId) {
        writeWebFonts(
          themeId,
          this.families.filter((loaded) => loaded !== family),
        );
      }
    });
  }
}

export function provideWebFonts(fonts: ThemeWebFonts): void {
  setContext(CONTEXT, fonts);
}

/** The open theme's web fonts, or `null` outside the workbench (a field rendered on its own). */
export function useWebFonts(): ThemeWebFonts | null {
  return getContext<ThemeWebFonts | undefined>(CONTEXT) ?? null;
}
