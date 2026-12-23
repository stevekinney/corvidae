/**
 * Copies a caller's accounting input into plain data before anything reads it: own enumerable data
 * properties only. An inherited value, an accessor, a symbol key, a `__proto__` key, an array, a
 * class instance or deep nesting, a cycle included, refuses the whole input. A property set to
 * `undefined` is treated as absent. No accounting value holds an array.
 *
 * @module accounting-copy
 */

const MAXIMUM_DEPTH = 6;

type Copied = Readonly<{ value: unknown }> | undefined;

/** An own property set to `undefined` is left out of the copy, exactly as if it were absent. */
const ABSENT = { value: undefined } as const;

function copyProperty(owner: object, key: string | symbol, depth: number): Copied {
  if (typeof key !== 'string' || key === '__proto__') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  // An accessor's descriptor has no `value`. It is refused without being run.
  if (!descriptor?.enumerable || !('value' in descriptor)) return undefined;
  return descriptor.value === undefined ? ABSENT : copyAccountingData(descriptor.value, depth);
}

function copyObject(value: object, depth: number): Copied {
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (depth >= MAXIMUM_DEPTH) return undefined;
  const entries: [string, unknown][] = [];
  for (const key of keys) {
    const item = copyProperty(value, key, depth + 1);
    if (item === undefined) return undefined;
    if (item !== ABSENT) entries.push([key as string, item.value]);
  }
  return { value: Object.fromEntries(entries) };
}

/** The copy of `value`, or `undefined` when it holds anything but plain own data. */
export function copyAccountingData(value: unknown, depth = 0): Copied {
  if (typeof value === 'object') return value === null ? { value } : copyObject(value, depth);
  // The schema judges numbers, and refuses every other type the input does not name.
  return ['string', 'number', 'boolean'].includes(typeof value) ? { value } : undefined;
}
