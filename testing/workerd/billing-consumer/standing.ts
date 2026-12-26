import type { PlanState, PurchaseState } from '@lostgradient/billing';

// What keeps something from being sold again. The pages ask here, so that they agree.

/** Whether a plan has not ended. Billing starts no second subscription beside one. */
export function isLive(
  plan: PlanState | null | undefined,
): plan is PlanState & { status: Exclude<PlanState['status'], 'ended'> } {
  return plan != null && plan.status !== 'ended';
}

/**
 * How the purchase of a product that billing will not sell again stands, or `undefined` when it
 * would sell it, as it does once every purchase has been refunded or lost to a dispute.
 */
export function held(purchases: PurchaseState[], product: string) {
  const statuses = purchases
    .filter((purchase) => purchase.product === product)
    .map((purchase) => purchase.status);
  return (['owned', 'processing', 'disputed'] as const).find((status) => statuses.includes(status));
}
