/** Why a launch's environment may not start. */
export type EnvironmentRefusal =
  /** A restore names a different reference than the launch, or the launch names none. */
  | 'mismatched-restore'
  /** The launch names a reference and the host gave no verifier to check it. */
  | 'no-verifier'
  /** The verifier threw or rejected, so the host could not decide. */
  | 'unavailable'
  /** The verifier answered something other than exactly `true`. */
  | 'rejected';

/** The decision on a launch's environment: it may start, or why it may not. */
type EnvironmentAdmission =
  { readonly admitted: true } | { readonly admitted: false; readonly refusal: EnvironmentRefusal };

/** The parts of a launch the decision reads. */
type EnvironmentAdmissionLaunch = {
  readonly environmentRef?: string | undefined;
  readonly restoreFrom?: { readonly environmentRef: string } | undefined;
};

/**
 * Decide whether the launch's environment may start (PER-9, PER-10, OC-10), before anything exists
 * to undo: no process, slot or record. A restore under a different or missing reference is refused
 * before the host is asked. A launch that names no reference needs no verifier. Only an answer of
 * exactly `true` accepts; a throw or a rejection means the host could not decide, and refuses.
 * The WebSocket host and the exported conformance suites both call this, so the suites check the
 * decision the host ships.
 */
export async function admitEnvironment(
  launch: EnvironmentAdmissionLaunch,
  verify: ((environmentRef: string) => Promise<boolean> | boolean) | undefined,
): Promise<EnvironmentAdmission> {
  const { environmentRef, restoreFrom } = launch;
  if (restoreFrom !== undefined && restoreFrom.environmentRef !== environmentRef) {
    return { admitted: false, refusal: 'mismatched-restore' };
  }
  if (environmentRef === undefined) return { admitted: true };
  if (verify === undefined) return { admitted: false, refusal: 'no-verifier' };
  let verdict: unknown;
  try {
    verdict = await verify(environmentRef);
  } catch {
    return { admitted: false, refusal: 'unavailable' };
  }
  return verdict === true ? { admitted: true } : { admitted: false, refusal: 'rejected' };
}
