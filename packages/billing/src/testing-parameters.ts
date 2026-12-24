/**
 * The parameters the Stripe stand-in models, and the one check that refuses all the others. A value
 * it would drop or change instead would let a test pass for a request Stripe treats differently.
 */

/** An error answered to the caller in Stripe's shape. */
export class StripeFailure extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code?: string,
    readonly type = 'invalid_request_error',
  ) {
    super(message);
  }
}

/** A request's parameters as written: `a[b]=c` is `a` holding a branch that holds `b`. */
type Tree = Map<string, Tree | string>;

/** Reads one value, or refuses it by the name it was given under. */
export type Reader = (value: Tree | string, name: string) => unknown;

/** Parameters that passed their reader. */
export type Parameters_ = Record<string, unknown>;

/** `a[b][0]=c` as a tree. A parameter given twice is refused rather than one value dropped. */
export function decode(query: URLSearchParams): Tree {
  const root: Tree = new Map();
  for (const [key, value] of query) {
    const path = key.replaceAll(']', '').split('[');
    const last = path.pop()!;
    let node = root;
    for (const segment of path) {
      let child = node.get(segment);
      if (child === undefined) node.set(segment, (child = new Map() as Tree));
      if (typeof child === 'string') throw new StripeFailure(`Received ${key} twice.`);
      node = child;
    }
    const slot = last === '' ? String(node.size) : last;
    if (node.has(slot)) throw new StripeFailure(`Received ${key} twice.`);
    node.set(slot, value);
  }
  return root;
}

const invalid = (name: string) =>
  new StripeFailure(`Invalid value for ${name}.`, 400, 'parameter_invalid');

/** A string that `accepts` allows. */
const scalar =
  (accepts: (value: string) => boolean): Reader =>
  (value, name) => {
    if (typeof value !== 'string' || !accepts(value)) throw invalid(name);
    return value;
  };

/** A string that is not empty. */
export const text: Reader = scalar((value) => value !== '');
/** `true` or `false`, as a form sends them. */
export const boolean: Reader = scalar((value) => value === 'true' || value === 'false');
/** One of these strings. */
export const oneOf = (...values: string[]): Reader => scalar((value) => values.includes(value));
/** A string the pattern matches. */
export const matching = (pattern: RegExp): Reader => scalar((value) => pattern.test(value));
/** A whole number in this range. */
export const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER): Reader =>
  scalar((value) => /^\d+$/.test(value) && Number(value) >= minimum && Number(value) <= maximum);

/** A branch holding only the parameters of `shape`, at whatever depth they are. */
export function object(shape: Record<string, Reader>): Reader {
  const readers = new Map(Object.entries(shape));
  return (value, name) => {
    if (typeof value === 'string') throw invalid(name);
    return Object.fromEntries(
      [...value].map(([key, child]) => {
        const inner = name === '' ? key : `${name}[${key}]`;
        const reader = readers.get(key);
        if (reader === undefined) {
          throw new StripeFailure(
            `Received unknown parameter: ${inner}, or one this stand-in does not model.`,
            400,
            'parameter_unknown',
          );
        }
        return [key, reader(child, inner)];
      }),
    );
  };
}

/** A branch whose keys are all numbers, as a list of at most `maximum`. */
export const list =
  (item: Reader, maximum = Number.MAX_SAFE_INTEGER): Reader =>
  (value, name) => {
    if (typeof value === 'string' || value.size > maximum) throw invalid(name);
    return [...value]
      .toSorted(([a], [b]) => Number(a) - Number(b))
      .map(([key, child]) => {
        if (!/^\d+$/.test(key)) throw invalid(name);
        return item(child, `${name}[${key}]`);
      });
  };

/** Any keys with string values. An empty string in place of them all unsets every one. */
export const metadata: Reader = (value, name) => {
  if (value === '') return '';
  if (typeof value === 'string') throw invalid(name);
  return Object.fromEntries(
    [...value].map(([key, child]) => {
      if (typeof child !== 'string') throw invalid(`${name}[${key}]`);
      return [key, child];
    }),
  );
};

/** The parameters of a request that `shape` allows. */
export const read = (tree: Tree, shape: Record<string, Reader>): Parameters_ =>
  object(shape)(tree, '') as Parameters_;
