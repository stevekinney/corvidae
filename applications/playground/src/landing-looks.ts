/**
 * The landing page's "Same button, your brand" row: Cinder's own look, then each ready-made theme
 * of the theme builder that changes only the brand color and corners, with the colors the builder gives it, already fitted to the contrast checks.
 */
import type { LandingLook } from './native-document-data.ts';
import { cinderThemeBase } from './shell-app/theme-builder-base.ts';
import { createEnvelope } from './shell-app/theme-envelope.ts';
import { createRuntimeEvaluator } from './shell-app/theme-runtime-evaluator.ts';
import { STARTING_LOOKS, startingLookState } from './shell-app/theme-starting-looks.ts';

/**
 * The properties a look must set: the ones it changes, and every one computed from those. Cinder
 * computes the latter, such as the hover fill, once at the page's root, so a look that set only the
 * accent kept Cinder's blue under the pointer.
 */
function propertiesToSet(
  changed: readonly string[],
  modes: readonly ReadonlyMap<string, string>[],
): Set<string> {
  const names = new Set(changed);
  // A set visits what is added while it is walked, so this follows a chain of references.
  for (const source of names) {
    for (const properties of modes) {
      for (const [name, value] of properties) {
        if (value.includes(`var(${source})`) || value.includes(`var(${source},`)) names.add(name);
      }
    }
  }
  return names;
}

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
    // The row shows one button in each brand color; a look with its own surfaces needs a page.
    if (look.surfaces !== undefined) continue;
    const result = await startingLookState({ look, envelope: shipped, evaluator, revision: 0 });
    if (!result.ok) throw new Error(`[landing] could not build ${look.name}: ${result.message}`);
    const themed = { ...shipped, ...result.state, name: look.name };
    const light = await properties(themed, 'light');
    const dark = await properties(themed, 'dark');
    const declarations: string[] = [];
    const changed = [...light.keys()].filter(
      (name) =>
        base.light.get(name) !== light.get(name) ||
        base.dark.get(name) !== (dark.get(name) ?? light.get(name)),
    );
    const names = propertiesToSet(changed, [light, dark]);
    for (const [name, lightValue] of light) {
      if (!names.has(name)) continue;
      const darkValue = dark.get(name) ?? lightValue;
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
