import { OwnedProcessGroupUnverifiedError } from './owned-process-group.ts';
import { OwnedProcessLeaseError, type RetiredLease } from './owned-process-lease.ts';

/**
 * A retirement's result in the vocabulary the session core reports cleanup in: `complete` means the
 * group was verified gone, `incomplete` means a required action was tried and its deadline or
 * observation failed, `unknown` means ownership or absence could not be established. The three
 * words match Ventriloquist's `CleanupOutcome`; this package never imports it.
 */
export type CleanupOutcome = 'complete' | 'incomplete' | 'unknown';

/**
 * Classify one retirement (CLN-6): resolving with a recorded group verified gone is `complete`; a
 * group that did not exit, or a budget that expired, is `incomplete`; everything else is `unknown`,
 * including a retirement that resolved with nothing verified, a reused pid, an unverified lease,
 * a change of ownership, `OwnedProcessGroupUnverifiedError` and any failure this package does not
 * recognize. A lost process is therefore never reported gone on an assumption.
 */
export async function cleanupOutcomeOf(retirement: Promise<RetiredLease>): Promise<CleanupOutcome> {
  let retired: RetiredLease;
  try {
    retired = await retirement;
  } catch (error) {
    if (error instanceof OwnedProcessGroupUnverifiedError) return 'unknown';
    if (
      error instanceof OwnedProcessLeaseError &&
      (error.failure === 'did-not-exit' || error.failure === 'budget-expired')
    ) {
      return 'incomplete';
    }
    return 'unknown';
  }
  return retired.processGroup === undefined ? 'unknown' : 'complete';
}
