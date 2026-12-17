import { AsyncLocalStorage } from 'node:async_hooks';

/** A Worker that imports a Node module, so it runs only under the `nodejs_compat` flag. */
export default {
  fetch(): Response {
    return new Response(typeof AsyncLocalStorage === 'function' ? 'node' : 'missing');
  },
};
