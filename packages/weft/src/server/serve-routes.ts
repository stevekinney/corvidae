import { overlapsReservedRoute } from '@lostgradient/backchannel/internals';
import type { ServeRoutes } from './host.ts';

/**
 * Copy the caller's extra routes after rejecting any key that would shadow one
 * of Weft's own endpoints. Bun matches `routes` before the `fetch` fallback
 * where the entire API is dispatched, and `fetch` never runs for a path a route
 * already matched, so an overlapping key would answer in place of the API.
 */
export function resolveServeRoutes(routes: ServeRoutes | undefined): ServeRoutes {
  const resolvedRoutes: ServeRoutes = { ...routes };
  for (const routeKey of Object.keys(resolvedRoutes)) {
    if (overlapsReservedRoute(routeKey)) {
      throw new Error(
        `serve() routes must not claim Weft's own paths, but "${routeKey}" overlaps /api, /v1, /mcp, /jsonrpc, or a direct route such as /openapi.json`,
      );
    }
  }
  return resolvedRoutes;
}
