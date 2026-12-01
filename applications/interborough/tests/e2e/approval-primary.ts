import type { Locator, Page } from '@playwright/test';

/**
 * The words of the sample world's refund approval's primary action (COR-2723). The refund cannot
 * be undone and its arguments name an amount, so its primary says what pressing it does rather
 * than "Approve"; an action the page cannot name keeps plain "Approve". The deck's own Approve
 * (inside "Review in deck") is plain, since it only chooses.
 */
export const REFUND_PRIMARY = 'Refund $42.00';

/** The decision controls the refund approval offers, in reading order: Deny, then the primary. */
export const REFUND_DECISIONS: readonly string[] = ['Deny', REFUND_PRIMARY];

/**
 * Whichever primary the card draws inside `scope`: plain "Approve" for an action the Bureau does not
 * mark irreversible, or the named "Refund $N" for one it does. For a spec whose approval comes from
 * a real run, where the tool's class decides the label and the spec must not wait on the wrong one.
 */
export function decisionPrimary(scope: Locator | Page): Locator {
  return scope.getByRole('button', { name: /^(Approve|Refund \$[\d,]+(\.\d{2})?)$/ });
}

/** The refund approval's primary action inside `scope` (the open approval, or the whole page). */
export function refundPrimary(scope: Locator | Page): Locator {
  return scope.getByRole('button', { name: REFUND_PRIMARY, exact: true });
}
