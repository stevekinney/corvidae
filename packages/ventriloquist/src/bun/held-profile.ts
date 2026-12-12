import type { ProcessProfile } from './process-types.ts';

/**
 * The profile copy each Bun backend spawns from, environment included. It lives here and nowhere
 * else, keyed by the backend, so that `cleanup()` can drop it and a test can see that it did
 * (CLN-9). The copy exists to survive a caller changing its own object; once the process has been
 * cleaned up nothing spawns from it, so nothing keeps the environment.
 */
const held = new WeakMap<object, ProcessProfile>();

/** Keep the copy `backend` will spawn from. */
export function holdProfile(backend: object, profile: ProcessProfile): void {
  held.set(backend, profile);
}

/** The copy `backend` still holds, or `undefined` once it was cleaned up. */
export function heldProfile(backend: object): ProcessProfile | undefined {
  return held.get(backend);
}

/** Drop the copy: the environment is not kept past cleanup. Dropping twice does nothing. */
export function dropProfile(backend: object): void {
  held.delete(backend);
}
