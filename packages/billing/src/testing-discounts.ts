/**
 * The Stripe stand-in's coupons and promotion codes. A discount never changes a price: it is kept
 * beside it, takes nothing off a product its coupon does not cover, and outlives a deleted coupon,
 * as a test account showed.
 */

import { missing, required } from './testing-page.ts';
import {
  boolean,
  decode,
  integer,
  list,
  metadata,
  object,
  oneOf,
  read,
  StripeFailure,
  text,
  type Parameters_,
} from './testing-parameters.ts';

/** A coupon as it was when a discount was made from it. */
export interface Coupon {
  id: string;
  percent_off: number | null;
  amount_off: number | null;
  duration: 'once' | 'repeating' | 'forever';
  duration_in_months: number | null;
  products: string[] | null;
}

const COUPON = {
  name: text,
  percent_off: integer(1, 100),
  amount_off: integer(1),
  currency: text,
  duration: oneOf('once', 'repeating', 'forever'),
  duration_in_months: integer(1),
  max_redemptions: integer(1),
  applies_to: object({ products: list(text) }),
  metadata,
};
const PROMOTION_CODE = {
  promotion: object({ type: oneOf('coupon'), coupon: text }),
  code: text,
  max_redemptions: integer(1),
  active: boolean,
  metadata,
};

/** What the discount takes off `amount` of `product`. */
export function amountOff(coupon: Coupon, product: string, amount: number): number {
  if (coupon.products !== null && !coupon.products.includes(product)) return 0;
  if (coupon.percent_off !== null) return Math.round((amount * coupon.percent_off) / 100);
  return Math.min(amount, coupon.amount_off ?? 0);
}

export function createDiscounts(next: (prefix: string) => string) {
  const coupons = new Map<string, Coupon>();
  const codes = new Map<string, { coupon: Coupon; left: number }>();

  function createCoupon(parameters: Parameters_) {
    const percent = parameters['percent_off'] as string | undefined;
    const amount = parameters['amount_off'] as string | undefined;
    if ((percent === undefined) === (amount === undefined)) {
      throw new StripeFailure('A coupon takes either percent_off or amount_off.');
    }
    if (amount !== undefined) required(parameters, 'currency');
    const duration = (parameters['duration'] ?? 'once') as Coupon['duration'];
    const months = parameters['duration_in_months'] as string | undefined;
    if ((duration === 'repeating') !== (months !== undefined)) {
      throw new StripeFailure('duration_in_months goes with a repeating coupon only.');
    }
    const applies = parameters['applies_to'] as Parameters_ | undefined;
    const coupon: Coupon = {
      id: next('coupon'),
      percent_off: percent === undefined ? null : Number(percent),
      amount_off: amount === undefined ? null : Number(amount),
      duration,
      duration_in_months: months === undefined ? null : Number(months),
      products: (applies?.['products'] as string[] | undefined) ?? null,
    };
    coupons.set(coupon.id, coupon);
    return { ...coupon, object: 'coupon', valid: true };
  }

  function createCode(parameters: Parameters_) {
    const promotion = (parameters['promotion'] ?? {}) as Parameters_;
    const id = required(promotion, 'coupon');
    const coupon = coupons.get(id);
    if (coupon === undefined) throw missing('coupon', id);
    const code = (parameters['code'] as string | undefined) ?? next('CODE');
    const limit = parameters['max_redemptions'] as string | undefined;
    codes.set(code, { coupon, left: limit === undefined ? Infinity : Number(limit) });
    return { id: next('promo'), object: 'promotion_code', code, active: true };
  }

  return {
    /** Takes one use of a code, and returns what it gives. */
    redeem(code: string): Coupon {
      const found = codes.get(code);
      if (found === undefined || found.left < 1 || !coupons.has(found.coupon.id)) {
        throw new Error(`The code ${code} cannot be used.`);
      }
      found.left -= 1;
      return found.coupon;
    },
    routes: {
      coupons(method: string, id: string | undefined, query: URLSearchParams): unknown {
        if (method === 'POST' && !id) return createCoupon(read(decode(query), COUPON));
        if (method !== 'DELETE' || !id) return undefined;
        read(decode(query), {});
        if (!coupons.delete(id)) throw missing('coupon', id);
        return { id, object: 'coupon', deleted: true };
      },
      promotion_codes(method: string, id: string | undefined, query: URLSearchParams): unknown {
        if (method !== 'POST' || id) return undefined;
        return createCode(read(decode(query), PROMOTION_CODE));
      },
    },
  };
}
