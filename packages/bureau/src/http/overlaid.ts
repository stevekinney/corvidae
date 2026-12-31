/** `base` with some of its members answered by `own`; every other is still `base`'s, read live. */
export function overlaid<T extends object>(base: T, own: Partial<T>): T {
  return Object.create(base, Object.getOwnPropertyDescriptors(own)) as T;
}
