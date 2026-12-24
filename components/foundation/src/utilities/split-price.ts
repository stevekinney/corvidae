/**
 * Splits a price written with its period ('$9/mo', '$29 / month') into the amount and the period,
 * so the pricing components set every unit in the same small muted type whichever way the price
 * was written. A `period` given on its own is used as written and the price is not split, and a
 * price that names no period stays exactly as given.
 */

const PRICE_PERIOD_PATTERN = /^([^/]+?)\s*(\/\s*[^/]{1,12})$/;

export function splitPrice(price: string, period?: string): { amount: string; unit: string } {
  if (period) return { amount: price, unit: period };
  const match = PRICE_PERIOD_PATTERN.exec(price.trim());
  return match
    ? { amount: match[1] ?? price, unit: match[2]?.replace(/^\/\s+/, '/') ?? '' }
    : { amount: price, unit: '' };
}
