/**
 * Replaces `prototype[name]` with `implementation` until the returned restore runs.
 *
 * The restore puts back the prototype's own property descriptor exactly, and deletes the property
 * when the prototype had none of its own. Assigning a saved method back instead
 * (`HTMLElement.prototype.getBoundingClientRect = original`) leaves an own property where the
 * method was inherited, and that property shadows a later stub on the ancestor prototype
 * (`Element.prototype`) for every test file that runs after it in the same process.
 * `scripts/check-prototype-method-assignments.ts` rejects that assignment in tests.
 *
 * The implementation is installed as-is, so a `function (this: HTMLElement)` stub sees the element
 * it was called on and may fall through to a method it read before the stub went in.
 */
export function stubPrototypeMethod<Prototype extends object, Name extends keyof Prototype>(
  prototype: Prototype,
  name: Name,
  implementation: Prototype[Name],
): () => void {
  const own = Object.getOwnPropertyDescriptor(prototype, name);
  Object.defineProperty(prototype, name, {
    configurable: true,
    enumerable: own?.enumerable ?? false,
    writable: true,
    value: implementation,
  });
  return () => {
    if (own) Object.defineProperty(prototype, name, own);
    else Reflect.deleteProperty(prototype, name);
  };
}
