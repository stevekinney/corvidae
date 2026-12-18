import { cinderThemeBase } from './shell-app/theme-builder-base.ts';
import { createEnvelope } from './shell-app/theme-envelope.ts';
import { createRuntimeEvaluator } from './shell-app/theme-runtime-evaluator.ts';

/**
 * Evaluates Cinder's shipped theme once, at build time, and fills `theme-shipped-values.ts`
 * with it, so the theme builder's server-rendered page already shows Cinder's values.
 */
export async function shippedThemeValuesPlugin(): Promise<Bun.BunPlugin> {
  const evaluator = createRuntimeEvaluator();
  const envelope = createEnvelope('shipped', 'Cinder default', cinderThemeBase());
  const values: Record<string, Record<string, string>> = {};
  for (const colorMode of ['light', 'dark'] as const) {
    const result = await evaluator.evaluate(envelope, 0, `${colorMode}/default`);
    if (!result.ok) {
      throw new Error(`Cinder's shipped theme does not evaluate in ${colorMode} mode.`);
    }
    values[colorMode] = Object.fromEntries(
      result.properties.map(({ name, value }) => [name, value]),
    );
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
