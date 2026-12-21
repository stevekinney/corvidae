import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';

/**
 * Evaluates Cinder's shipped theme once, at build time, and fills `theme-shipped-values.ts`
 * with it, so the theme builder's server-rendered page already shows Cinder's values.
 */
export async function shippedThemeValuesPlugin(
  candidate?: Record<string, Record<string, string>>,
): Promise<Bun.BunPlugin> {
  let values = candidate;
  if (values === undefined) {
    const { evaluateShippedTokenValues } = (await import(
      Bun.resolveSync(
        '@lostgradient/tokens/tooling/load-corpus',
        CINDER_COMPONENT_SOURCE.packageRoot,
      )
    )) as { evaluateShippedTokenValues: () => Promise<Record<string, Record<string, string>>> };
    values = await evaluateShippedTokenValues();
  }
  const contents = `export const SHIPPED_THEME_VALUES = ${JSON.stringify(values)};`;
  return {
    name: 'cinder-playground-shipped-theme-values',
    setup(build) {
      build.onLoad({ filter: /[/\\]theme-shipped-values\.ts$/ }, () => ({
        loader: 'ts',
        contents,
      }));
    },
  };
}
