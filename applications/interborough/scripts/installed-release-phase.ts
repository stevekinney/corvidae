/** The phases of a macOS installed-release verification, in the order a run reaches them. */
export type InstalledReleasePhase =
  | 'build'
  | 'archive-verification'
  | 'installed-journey'
  | 'reviewed-fixture'
  | 'relocation'
  | 'relocated-journey'
  | 'cleanup';

/** What a finished phase left behind, recorded in the receipt so a runner reads each exit apart. */
export type PhaseResult = { readonly phase: InstalledReleasePhase; readonly exit: 0 | 1 };

const failedPhases = new WeakMap<object, InstalledReleasePhase>();

/** The phase an error escaped from, or `undefined` when it never passed through {@link inPhase}. */
export function failedPhaseOf(error: unknown): InstalledReleasePhase | undefined {
  return typeof error === 'object' && error !== null ? failedPhases.get(error) : undefined;
}

/**
 * Runs one phase and, when it throws, remembers which phase it was. The thrown value is returned
 * unchanged so callers keep matching on its identity and message; the innermost phase wins.
 */
export async function inPhase<Result>(
  phase: InstalledReleasePhase,
  run: () => Promise<Result>,
  results?: PhaseResult[],
): Promise<Result> {
  try {
    const result = await run();
    results?.push({ phase, exit: 0 });
    return result;
  } catch (error) {
    if (typeof error === 'object' && error !== null && !failedPhases.has(error))
      failedPhases.set(error, phase);
    results?.push({ phase, exit: 1 });
    throw error;
  }
}
