/**
 * Cinder's shipped theme, evaluated at build time for light and dark mode with default motion.
 * `theme-shipped-values-plugin.ts` fills this module in the server and browser builds; unit
 * tests see it empty. The builder shows these values from the first paint, before its own
 * evaluator has answered (UX audit B1).
 */
export const SHIPPED_THEME_VALUES: Readonly<
  Record<'light' | 'dark', Readonly<Record<string, string>>>
> = { light: {}, dark: {} };
