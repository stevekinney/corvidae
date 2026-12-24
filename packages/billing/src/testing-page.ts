/** The pieces every part of the Stripe stand-in shares. */

import { StripeFailure, type Parameters_ } from './testing-parameters.ts';

/** Stripe's answer for an object it does not have. */
export const missing = (kind: string, id: string): StripeFailure =>
  new StripeFailure(`No such ${kind}: '${id}'`, 404, 'resource_missing');

/** A parameter Stripe cannot do without. */
export function required(parameters: Parameters_, key: string): string {
  const value = Object.hasOwn(parameters, key) ? parameters[key] : undefined;
  if (typeof value !== 'string') {
    throw new StripeFailure(`Missing required param: ${key}.`, 400, 'parameter_missing');
  }
  return value;
}

/** Metadata after an update: an empty value unsets its key, and `''` unsets them all. */
export function merged(current: Record<string, string>, update: unknown): Record<string, string> {
  if (update === '') return {};
  const entries = Object.entries({ ...current, ...(update as Record<string, string> | undefined) });
  return Object.fromEntries(entries.filter(([, value]) => value !== ''));
}

/** One page of a list, newest first. */
export interface Page<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

/**
 * Newest first, one page at a time, as Stripe lists. The cursor names any object of the kind, even
 * one the filter no longer matches.
 */
export function page<T extends { id: string }>(
  objects: Map<string, T>,
  kind: string,
  matches: (item: T) => boolean,
  parameters: Parameters_,
): Page<T> {
  const newest = [...objects.values()].toReversed();
  const after = parameters['starting_after'] as string | undefined;
  const cursor = newest.findIndex((item) => item.id === after);
  if (after !== undefined && cursor === -1) throw missing(kind, after);
  const rest = newest.slice(cursor + 1).filter(matches);
  const limit = Number(parameters['limit'] ?? 10);
  return { object: 'list', data: rest.slice(0, limit), has_more: rest.length > limit };
}
