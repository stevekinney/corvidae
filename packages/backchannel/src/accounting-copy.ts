/**
 * Copies a caller's accounting input into plain data before anything reads it: own enumerable data
 * properties only. An inherited value, an accessor, a symbol key, a `__proto__` key, an array, a
 * class instance, an explicit `undefined` or deep nesting, a cycle included, refuses the whole
 * input. No accounting value holds an array.
 *
 * @module accounting-copy
 */

const MAXIMUM_DEPTH = 6;

type Copied = Readonly<{ value: unknown }> | undefined;

function copyProperty(owner: object, key: string | symbol, depth: number): Copied {
  if (typeof key !== 'string' || key === '__proto__') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  // An accessor's descriptor has no `value`, so it is refused as `undefined` without being run.
  return descriptor?.enumerable ? copyAccountingData(descriptor.value, depth) : undefined;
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
    entries.push([key as string, item.value]);
  }
  return { value: Object.fromEntries(entries) };
}

/** The copy of `value`, or `undefined` when it holds anything but plain own data. */
export function copyAccountingData(value: unknown, depth = 0): Copied {
  if (typeof value === 'object') return value === null ? { value } : copyObject(value, depth);
  // The schema judges numbers, and refuses every other type the input does not name.
  return ['string', 'number', 'boolean'].includes(typeof value) ? { value } : undefined;
}
