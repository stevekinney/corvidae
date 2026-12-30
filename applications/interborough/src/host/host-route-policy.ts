import { revalidateAfterBody } from '@lostgradient/backchannel';
import type { BureauResourceInventoryEntry, WorkspaceOperationClass } from '@lostgradient/bureau';
import { createLiveOperationRegistry, type ServeOptions } from '@lostgradient/weft';
import { routes as clientRoutes } from '~/src/application/routes.ts';
import { ENGINE_PATH_PREFIXES } from './engine-proxy.ts';
import type { HostAuthority } from './host-authority.ts';
import type { HostSocketData } from './host-websocket.ts';

/** The admissions that skip the workspace's authorize and release. */
export type HostRouteAdmission =
  'durable-oauth-callback' | 'trigger-receive' | 'interactive-key-management' | 'worker-pairing';

/** The admission a route key declares, when it declares one. */
const routeAdmissions: Readonly<Record<string, HostRouteAdmission>> = {
  'GET /host/oauth/callback/:id': 'durable-oauth-callback',
  'POST /triggers/:workflow': 'trigger-receive',
  'POST /host/api-keys/jsonrpc': 'interactive-key-management',
  'POST /worker-pairing/v1/generation': 'worker-pairing',
  'POST /worker-pairing/v1/observe': 'worker-pairing',
  'POST /worker-pairing/v1/command': 'worker-pairing',
  'POST /worker-pairing/v1/position': 'worker-pairing',
};

/** A live registered route and its policy; delegated routes enumerate their own child catalog. */
export interface HostRouteInventoryEntry {
  /** Registered HTTP method and path, or a named delegated relay. */
  readonly key: string;
  /** Policy class for this route; null means its children own the resource policy. */
  readonly resourceClass: WorkspaceOperationClass | null;
  /** Actual delegated operations and mounts registered beneath this route. */
  readonly children?: readonly BureauResourceInventoryEntry[];
  /** Exact URL prefixes forwarded to the delegated engine. */
  readonly pathPrefixes?: readonly string[];
  /** Whether authorization is applied by the child protocol handler. */
  readonly delegated: boolean;
  /**
   * How a route is admitted when it is not by the workspace's membership. An OAuth redirect proves
   * authority through durable state and current initiating membership. A trigger delivery
   * (`trigger-receive`, COR-2169) is sent by an external sender with no session and no key: the
   * trigger's own `receive` authenticates it, so authorize and release are skipped, and the
   * public-origin guard, which also admits the proxy's `Host` for this one path, checks it. A
   * Worker's pairing call (`worker-pairing`, COR-3247) carries a one-use code or its record's key
   * and no workspace credential, and only the loopback guard admits it: no shared or public origin.
   */
  readonly admission?: HostRouteAdmission;
  /** Wire transports reachable through this registered entry. */
  readonly transports: readonly ('http' | 'sse' | 'websocket')[];
}

const routeClasses: Readonly<Record<string, WorkspaceOperationClass>> = {
  'GET /auth/sign-in': 'public-discovery',
  'GET /auth/callback': 'public-discovery',
  'GET /auth/session': 'public-discovery',
  'POST /auth/sign-out': 'public-discovery',
  'POST /host/api-keys/jsonrpc': 'administrator-shared',
  'GET /host/api-keys/access': 'private-owned',
  'GET /host/connected-apps/access': 'private-owned',
  'POST /host/connected-apps/jsonrpc': 'private-owned',
  'GET /settings/api-keys': 'private-owned',
  'GET /settings/connected-apps': 'private-owned',
  'HEAD /settings/api-keys': 'private-owned',
  'POST /settings/api-keys': 'private-owned',
  'HEAD /settings/connected-apps': 'private-owned',
  'POST /settings/connected-apps': 'private-owned',
  'GET /_assets/*': 'public-discovery',
  'HEAD /_assets/*': 'public-discovery',
  'POST /_remote/*': 'private-owned',
  'GET /.well-known/oauth-authorization-server': 'public-discovery',
  'GET /.well-known/oauth-protected-resource/bureau/mcp': 'public-discovery',
  'POST /oauth/register': 'public-discovery',
  'GET /oauth/authorize': 'public-discovery',
  'POST /oauth/authorize': 'public-discovery',
  'POST /oauth/token': 'public-discovery',
  'POST /oauth/revoke': 'public-discovery',
  'GET /api/v1/principal': 'private-owned',
  // Interborough's own API (COR-2019) answers as the local person, so it is a deployment operation:
  // a workspace member is refused before the handler, whose scopes are checked there too.
  'GET /api/runs': 'deployment-operator',
  'POST /api/runs': 'deployment-operator',
  'GET /api/runs/:run': 'deployment-operator',
  'POST /api/chats/:chat/messages': 'deployment-operator',
  'GET /api/agents': 'deployment-operator',
  'GET /api/schedules': 'deployment-operator',
  'POST /api/reviews/:review/decision': 'deployment-operator',
  'GET /api/openapi.json': 'deployment-operator',
  'GET /host/session': 'deployment-operator',
  'GET /host/providers': 'administrator-shared',
  'PUT /host/providers/:name': 'administrator-shared',
  'POST /host/providers/:name/test': 'administrator-shared',
  'DELETE /host/providers/:name': 'administrator-shared',
  'POST /host/providers/reload': 'administrator-shared',
  'PUT /host/catalog': 'administrator-shared',
  'GET /host/chatgpt': 'administrator-shared',
  'DELETE /host/chatgpt': 'administrator-shared',
  'GET /host/chatgpt/sign-in': 'administrator-shared',
  'DELETE /host/chatgpt/sign-in': 'administrator-shared',
  'POST /host/chatgpt/sign-in': 'administrator-shared',
  'GET /host/codex/models': 'administrator-shared',
  'GET /host/codex': 'administrator-shared',
  'POST /host/codex/install': 'administrator-shared',
  'GET /host/plugins': 'administrator-shared',
  'PUT /host/plugins/:name': 'administrator-shared',
  'PUT /host/plugins/:name/secrets/:key': 'administrator-shared',
  'DELETE /host/plugins/:name/secrets/:key': 'administrator-shared',
  'GET /host/clean-up': 'deployment-operator',
  'POST /host/clean-up': 'deployment-operator',
  'GET /host/panels': 'member-shared-read',
  'GET /host/plugins/:name/apps/:app': 'member-shared-read',
  'POST /host/plugins/:name/apps/:app/tool-calls': 'private-owned',
  'PUT /host/skills/sources/:id/trust': 'deployment-operator',
  'POST /host/skills/refresh': 'deployment-operator',
  'GET /host/tool-sources': 'administrator-shared',
  'PUT /host/tool-sources/:id': 'administrator-shared',
  'DELETE /host/tool-sources/:id': 'administrator-shared',
  'POST /host/tool-sources/:id/probe': 'administrator-shared',
  'POST /host/tool-sources/:id/test': 'administrator-shared',
  'GET /host/tool-sources/:id/affected-agents': 'administrator-shared',
  'GET /host/tool-sources/:id/editing': 'administrator-shared',
  'POST /host/tool-source-sign-ins': 'administrator-shared',
  'GET /host/tool-source-sign-ins/:signIn': 'administrator-shared',
  'PUT /host/tool-sources/:id/tools': 'administrator-shared',
  'POST /host/openapi-inspection': 'administrator-shared',
  'POST /host/tool-sources/:id/authorize': 'administrator-shared',
  'GET /host/oauth/callback/:id': 'administrator-shared',
  'GET /host/restart': 'deployment-operator',
  'GET /host/status': 'deployment-operator',
  'POST /host/restart': 'deployment-operator',
  'GET /host/storage': 'deployment-operator',
  'GET /host/storage/summary': 'deployment-operator',
  'GET /host/paths': 'deployment-operator',
  'GET /__dev/reload': 'deployment-operator',
  // A trigger delivery (COR-2169): the one route an external sender calls with no session. It is
  // `deployment-operator` for the inventory, and admitted by `trigger-receive` below.
  'POST /triggers/:workflow': 'deployment-operator',
  // A Worker's machine calls (COR-3247): `deployment-operator` for the inventory, and admitted by
  // `worker-pairing` above.
  'POST /worker-pairing/v1/generation': 'deployment-operator',
  'POST /worker-pairing/v1/observe': 'deployment-operator',
  'POST /worker-pairing/v1/command': 'deployment-operator',
  'POST /worker-pairing/v1/position': 'deployment-operator',
};

type HostHandler = (
  request: Request,
  server: Bun.Server<HostSocketData>,
) => Promise<Response | undefined>;

/**
 * Guard the actual registered handlers with the same inventory used by conformance tests. A route
 * admitted by `trigger-receive` is checked by `refusePublic`, the guard that also admits a public
 * origin's `Host`, and not by `refuse`; no other route is. A route admitted by `worker-pairing` is
 * checked by `refuseMachine`, the loopback guard alone.
 */
export function authorizeHostRoutes(
  routes: Readonly<Record<string, unknown>>,
  authority: HostAuthority,
  refuse: (request: Request) => Response | undefined,
  refusePublic: (request: Request) => Response | undefined = refuse,
  refuseMachine: (request: Request) => Response | undefined = refuse,
): Record<string, HostHandler | Record<string, HostHandler>> {
  const inventory = inventoryHostRoutes(routes);
  const guarded: Record<string, HostHandler | Record<string, HostHandler>> = {};
  const wrap = (
    handler: unknown,
    classification: WorkspaceOperationClass | null,
    admission?: HostRouteAdmission,
  ): HostHandler => {
    if (typeof handler !== 'function') throw new TypeError('Host routes require handlers');
    const guard =
      admission === 'trigger-receive'
        ? refusePublic
        : admission === 'worker-pairing'
          ? refuseMachine
          : refuse;
    const serve = async (request: Request, server: Bun.Server<HostSocketData>) => {
      const response: unknown = await Reflect.apply(handler, undefined, [request, server]);
      if (response !== undefined && !(response instanceof Response))
        throw new TypeError('Host handler returned an invalid response');
      return response;
    };
    // The class the authority judges; none for a route that admits its own callers or has none.
    const judged =
      admission === undefined && classification !== 'public-discovery' ? classification : null;
    return async (request, server) => {
      if (classification !== null) {
        const refusal = guard(request);
        if (refusal !== undefined) return refusal;
      }
      if (judged === null) return serve(request, server);
      const refusal = await authority.authorize(request, judged);
      if (refusal !== undefined) return refusal;
      const response = await serveAuthorized(request, server, judged);
      return response === undefined ? response : authority.release(request, judged, response);
    };
    /** Serve a caller whose authority is judged again once its body has arrived. */
    async function serveAuthorized(
      request: Request,
      server: Bun.Server<HostSocketData>,
      resourceClass: WorkspaceOperationClass,
    ) {
      let refused: Response | undefined;
      const received = revalidateAfterBody(request, async () => {
        refused = await authority.authorize(request, resourceClass);
        return refused === undefined;
      });
      // Bun sets a route's parameters on the request it routed, not on one built from it.
      if (received !== request && 'params' in request)
        Object.assign(received, { params: request.params });
      try {
        return await serve(received, server);
      } catch (error) {
        if (refused === undefined) throw error;
        return refused;
      }
    }
  };
  for (const [path, handlers] of Object.entries(routes)) {
    if (typeof handlers === 'function') {
      guarded[path] = wrap(handlers, null);
      continue;
    }
    if (handlers === null || typeof handlers !== 'object')
      throw new TypeError('Invalid host routes');
    const methods: Record<string, HostHandler> = {};
    for (const [method, handler] of Object.entries(handlers)) {
      const entry = inventory.find((candidate) => candidate.key === `${method} ${path}`);
      if (entry === undefined) throw new TypeError('Unclassified host route');
      methods[method] = wrap(handler, entry.resourceClass, entry.admission);
    }
    guarded[path] = methods;
  }
  return guarded;
}

/**
 * The classes of the operations this host contributes to the Bureau's catalog, which the Bureau's
 * own operation map does not name: the class each one's `authorize` enforces.
 */
const contributedOperationClasses: ReadonlyMap<
  string,
  BureauResourceInventoryEntry['workspaceClass']
> = new Map([
  ...[
    'interborough.connections.list',
    'interborough.connections.get',
    'interborough.connections.authorize',
    'interborough.connections.disconnect',
    'interborough.connections.grants.list',
    'interborough.connections.grants.create',
    'interborough.connections.grants.revoke',
    // COR-3670: only the Workers the caller paired.
    'interborough.workers.choices',
  ].map((name) => [name, 'private-owned'] as const),
  ...[
    'interborough.workers.list',
    'interborough.workers.pairing.create',
    'interborough.workers.pairing.get',
    'interborough.workers.pairing.cancel',
    'interborough.workers.revoke',
  ].map((name) => [name, 'administrator-shared'] as const),
]);

const classified = (entry: BureauResourceInventoryEntry): BureauResourceInventoryEntry => {
  const workspaceClass = contributedOperationClasses.get(entry.key);
  return workspaceClass === undefined ? entry : Object.freeze({ ...entry, workspaceClass });
};

/** Capture the exact object passed to Bun; a new route or method must explicitly declare policy. */
export function inventoryHostRoutes(
  routes: Readonly<Record<string, unknown>>,
  bureauChildren: readonly BureauResourceInventoryEntry[] = [],
): readonly HostRouteInventoryEntry[] {
  const shells = new Set(clientRoutes.map((route) => route.pattern));
  const entries: HostRouteInventoryEntry[] = [];
  for (const [path, handlers] of Object.entries(routes)) {
    if (path === '/bureau/*' && typeof handlers === 'function') {
      entries.push({
        key: '* /bureau/*',
        resourceClass: null,
        children: bureauChildren.map(classified),
        delegated: true,
        transports: ['http', 'sse', 'websocket'],
      });
      continue;
    }
    if (handlers === null || typeof handlers !== 'object')
      throw new TypeError(`Unclassified host route ${path}`);
    for (const method of Object.keys(handlers)) {
      const key = `${method} ${path}`;
      const resourceClass = Object.hasOwn(routeClasses, key)
        ? routeClasses[key]
        : method === 'GET' && (path === '/assets/*' || shells.has(path))
          ? 'public-discovery'
          : undefined;
      if (resourceClass === undefined) throw new TypeError(`Unclassified host route ${key}`);
      entries.push(
        Object.freeze({
          key,
          resourceClass,
          delegated: false,
          ...(Object.hasOwn(routeAdmissions, key) ? { admission: routeAdmissions[key] } : {}),
          transports: Object.freeze(
            path === '/__dev/reload' ? (['sse'] as const) : (['http'] as const),
          ),
        }),
      );
    }
  }
  return Object.freeze(entries.sort((a, b) => a.key.localeCompare(b.key)));
}

/** The relay is a separate deployment plane, including operations hidden from public discovery. */
export function inventoryEngineRelay(
  options: Pick<ServeOptions, 'operations' | 'routes'> = {},
): HostRouteInventoryEntry {
  const registry = createLiveOperationRegistry(
    options.operations === undefined ? {} : { additionalOperations: options.operations },
  );
  const children: BureauResourceInventoryEntry[] = registry.list().map((operation) => ({
    kind: 'operation',
    key: operation.name,
    workspaceClass: 'deployment-operator',
    transports: Object.entries(operation.transports)
      .filter(([, available]) => available)
      .map(([transport]) => transport),
  }));
  for (const path of Object.keys(options.routes ?? {})) {
    children.push({
      kind: 'mount',
      key: path,
      workspaceClass: 'deployment-operator',
      transports: ['http'],
    });
  }
  return Object.freeze({
    key: '* engine-proxy',
    resourceClass: 'deployment-operator',
    delegated: true,
    children: Object.freeze(children),
    pathPrefixes: ENGINE_PATH_PREFIXES,
    transports: ['http', 'sse', 'websocket'] as const,
  });
}
