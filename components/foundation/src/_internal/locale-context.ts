import { createContext } from 'svelte';

import { optionalContext } from './optional-context.ts';

export type TextDirection = 'ltr' | 'rtl';

export type LocaleContext = {
  /** BCP 47 locale tag used by locale-aware components when no local prop is set. */
  readonly locale: string | undefined;
  /** Text direction for components that need direction-aware behavior. */
  readonly direction: TextDirection | undefined;
};

const [getLocaleContextStrict, setLocaleContextRaw, hasLocaleContext] =
  createContext<LocaleContext>();

export function setLocaleContext(context: LocaleContext): void {
  setLocaleContextRaw(context);
}

export const getLocaleContext: () => LocaleContext | undefined = optionalContext(
  getLocaleContextStrict,
  hasLocaleContext,
);

function isValidLocale(tag: string | undefined): tag is string {
  if (tag === undefined) return false;
  try {
    return Intl.getCanonicalLocales(tag).length > 0;
  } catch {
    return false;
  }
}

/**
 * The first candidate a formatter accepts, or `en-US`: an invalid tag would make every `Intl`
 * formatter throw while rendering.
 */
export function resolveLocale(...candidates: (string | undefined)[]): string {
  return candidates.find(isValidLocale) ?? 'en-US';
}
