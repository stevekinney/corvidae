import type { ThemePreviewContext } from './theme-preview-message.ts';
import { SHIPPED_THEME_VALUES } from './theme-shipped-values.ts';

const seeds = new Map<string, ReadonlyMap<string, string>>();

/**
 * Cinder's own value of every CSS property in a context, known before the evaluator answers:
 * built in for default motion, empty for the reduced-motion contexts.
 */
export function shippedSeed(context: ThemePreviewContext): ReadonlyMap<string, string> {
  if (context.motion !== 'default') return new Map();
  let seed = seeds.get(context.colorMode);
  if (seed === undefined) {
    seed = new Map(Object.entries(SHIPPED_THEME_VALUES[context.colorMode]));
    seeds.set(context.colorMode, seed);
  }
  return seed;
}
