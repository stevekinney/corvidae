/**
 * The landing page's "Same button, your brand" row: Cinder's own look, then each starting look of
 * the theme builder with the colors the builder gives it, already fitted to the contrast checks.
 */
import type { LandingLook } from './native-document-data.ts';
import { cinderThemeBase } from './shell-app/theme-builder-base.ts';
import { createEnvelope } from './shell-app/theme-envelope.ts';
import { createRuntimeEvaluator } from './shell-app/theme-runtime-evaluator.ts';
import { STARTING_LOOKS, startingLookState } from './shell-app/theme-starting-looks.ts';

async function computeLandingLooks(): Promise<LandingLook[]> {
  const evaluator = createRuntimeEvaluator();
  const shipped = createEnvelope('shipped', 'Cinder', cinderThemeBase());

  async function properties(envelope: typeof shipped, mode: 'light' | 'dark') {
    const evaluation = await evaluator.evaluate(envelope, 0, `${mode}/default`);
    if (!evaluation.ok) {
      throw new Error(
        `[landing] could not evaluate ${envelope.name}: ${evaluation.diagnostics[0]?.message}`,
      );
    }
    return new Map(evaluation.properties.map(({ name, value }) => [name, value]));
  }

  const base = {
    light: await properties(shipped, 'light'),
    dark: await properties(shipped, 'dark'),
  };
  const looks: LandingLook[] = [{ id: 'cinder', name: 'Cinder', style: '' }];
  for (const look of STARTING_LOOKS) {
    const result = await startingLookState({ look, envelope: shipped, evaluator, revision: 0 });
    if (!result.ok) throw new Error(`[landing] could not build ${look.name}: ${result.message}`);
    const themed = { ...shipped, ...result.state, name: look.name };
    const light = await properties(themed, 'light');
    const dark = await properties(themed, 'dark');
    const declarations: string[] = [];
    for (const [name, lightValue] of light) {
      const darkValue = dark.get(name) ?? lightValue;
      if (base.light.get(name) === lightValue && base.dark.get(name) === darkValue) continue;
      const value =
        lightValue === darkValue ? lightValue : `light-dark(${lightValue}, ${darkValue})`;
      declarations.push(`${name}: ${value}`);
    }
    looks.push({ id: look.id, name: look.name, style: declarations.join('; ') });
  }
  return looks;
}

let looks: Promise<LandingLook[]> | undefined;

/** Computed once a process: the looks change only with the source. */
export function landingLooks(): Promise<LandingLook[]> {
  looks ??= computeLandingLooks();
  return looks;
}
