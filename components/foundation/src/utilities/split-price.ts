/**
 * Finds the period written into a price ('$9/mo', '$29 / month'), so the pricing components can set
 * it small and muted. The application's text is kept: `amount` and `unit` joined are the price, with
 * its own spaces around the slash. A price is split only when the amount holds a digit and what
 * follows the slash starts with a letter, so '1/2 off', '24/7 support' and '$10/$12' stay whole.
 * A `period` given on its own is used as written and the price is not split.
 */

const PRICE_PERIOD_PATTERN = /^([^/]*?\d[^/]*?)(\s*\/\s*\p{L}[^/]{0,11})$/u;

export function splitPrice(price: string, period?: string): { amount: string; unit: string } {
  if (period) return { amount: price, unit: period };
  const match = PRICE_PERIOD_PATTERN.exec(price);
  return { amount: match?.[1] ?? price, unit: match?.[2] ?? '' };
}
