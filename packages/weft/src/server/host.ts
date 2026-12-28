import type { ServeOptions } from '@lostgradient/node-host';

import type { WebSocketData } from './json-rpc-websocket-runtime.ts';

/** Host operations Weft needs after a runtime binds its listener. */
export type ServerHandle<Data> = {
  readonly hostname?: string | undefined;
  readonly port?: number | undefined;
  readonly ready?: Promise<void> | undefined;
  publish(topic: string, message: string): number;
  requestIP(
    request: Request,
  ): { address: string; family: 'IPv4' | 'IPv6'; port: number } | null | undefined;
  stop(closeActiveConnections?: boolean): void;
  timeout(request: Request, seconds: number): void;
  upgrade(request: Request, options: { data: Data }): boolean;
};

/** The caller-selected runtime binding function. */
export type ServerHost<Data> = (options: ServeOptions<Data>) => ServerHandle<Data>;

/**
 * Bun route table accepted by `serve({ host: bunServerHost, routes })`.
 *
 * It is Bun's own `routes` type, parameterized by the data Weft attaches to its
 * WebSocket connections, so a route handler receives the same `server` that
 * Weft's own handlers do.
 *
 * @example
 * ```ts
 * import type { ServeRoutes } from '@lostgradient/weft';
 *
 * const routes: ServeRoutes = {
 *   '/status': new Response('ok'),
 *   '/reports/:id': (request) => Response.json({ id: request.params['id'] }),
 * };
 * void routes;
 * ```
 */
export type ServeRoutes = NonNullable<ServeOptions<WebSocketData>['routes']>;
