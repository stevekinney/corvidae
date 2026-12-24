# Backchannel MCP

An application that serves its own operation catalog through `createOperationHandler` can mount its `mcpExposable` operations as MCP tools with `createOperationMcpMount(options)`, on the 2026-07-28 and 2025-11-25 protocol lanes. Each such operation becomes a tool of its own name whose input schema is the operation's, and each call runs through the full catalog pipeline (transport `mcp`, access policy, parsing, `authorize`, output validation) as the principal the handler authenticated. A unary operation answers with its validated output as `structuredContent`; a `subscription` operation answers with the elements recorded after its `fromCursor`, up to `maxEvents` (default 100), and the cursor to resume from, so a client polls it instead of holding a stream; a catalog fault, a refused caller included, is a tool error result. The mount is stateless like `/mcp` and starts nothing the catalog does not.

Supply the host’s name and version in `serverInfo`. Other options include `pathPrefix` (default `/mcp`), `maxBodyBytes`, `maxEvents`, `idleMs` (how long a `subscription` tool waits for the next element, default 250 ms), and two for MCP Apps. `resources` injects `OperationMcpResource` entries (a `ui://` page, say) that the server lists and reads, each optionally narrowed per caller by `authorize`, so a caller it refuses finds the resource neither listed nor readable; the `resources` capability is advertised only when there is at least one. `toolMeta` attaches `_meta` to a tool's listing by operation name, such as the `ui.resourceUri` that links a tool to a page. `instructions` is the text a client reads from the handshake to learn how a model should use the server. `toolNames` maps an operation name to the tool name the server publishes, for a tool whose public name cannot be an operation name (an operation name allows no underscore); a call still runs the original operation, and `toolMeta` stays keyed by the operation name. A tool name that is empty, too long, uses a character outside letters, digits, `_`, `-` and `.`, or repeats another throws a `RangeError`. The mount knows nothing of what a resource holds: the application builds the page and hands it in.

```ts
import { createOperationHandler, defineOperation } from '@lostgradient/backchannel';
import { createOperationMcpMount } from '@lostgradient/backchannel-mcp';
import { z } from 'zod';

const echo = defineOperation({
  name: 'probe.echo',
  mcpExposable: true,
  summary: 'Echo a message',
  destructive: false,
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  access: { kind: 'public' },
  transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  invoke: async ({ input }) => ({ message: input.message }),
});

export const handler = createOperationHandler({
  operations: [echo],
  host: {},
  mounts: [
    createOperationMcpMount({
      serverInfo: { name: 'probe', title: 'Probe', version: '1.0.0' },
      resources: [
        {
          uri: 'ui://probe/page',
          name: 'probe-page',
          mimeType: 'text/html;profile=mcp-app',
          text: '<!doctype html><title>probe</title>',
          _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
        },
      ],
      toolMeta: { 'probe.echo': { ui: { resourceUri: 'ui://probe/page' } } },
    }),
  ],
});
```

The mount serves catalog tools and injected resources, including when its host runs on Cloudflare Workers. [`@lostgradient/bureau`](../bureau/README.md#mcp-adapter-cor-839-cor-910) is the consumer in this repository.

## Upgrading

These changes apply to `@lostgradient/backchannel-mcp/velveteen`, with Velveteen's [upgrading notes](../velveteen/README.md#upgrading):

- **`start`**: the group `mountCatalog` returns takes `{ publicOrigin, mountPath }` instead of the base path string. A wrapper passes its argument through; a direct caller, such as a Durable Object, calls `start({ publicOrigin, mountPath: '/api' })`.
- **`machineFormPaths`**: removed from the group. Delete it; a client with no cookie and no `Origin` passes.
- **`waitUntil`**: code that builds a Velveteen `FetchArrival` by hand adds it.
- **Newly refused requests**: Velveteen refuses a write from a client that sends a cookie but no `Origin`, and one with `Sec-Fetch-Site: none`. A page on another site cannot write, even with a bearer token.

## Serving over stdio

A local agent such as Claude Code can launch an application as a child process and speak MCP over its stdin and stdout. `serveOperationMcpStdio(options)` from `@lostgradient/backchannel-mcp/stdio` serves the same `mcpExposable` operations as tools there, on the same protocol lanes as the HTTP mount, as newline-delimited JSON-RPC. It takes the `operations` and `host` that `createOperationHandler` takes, plus `serverInfo`. Each `tools/call` runs through the same catalog pipeline as on HTTP, with transport `mcp`, as `principal`; a refused or invalid call is a tool error result. A local child process has no request to authenticate, so `principal` defaults to `principalFromStdioLocal()`, which holds no scopes: an operation that requires a scope is refused unless you pass `principalFromStdioLocal(vocabulary)` with a vocabulary that grants it, or a principal of your own.

The streams default to `process.stdin` and `process.stdout`; pass `input` and `output` to serve other Node streams. Only protocol frames are written to `output`, and the server's diagnostics go to stderr, so code the catalog runs must log to stderr, not stdout. The returned handle's `closed` promise settles when the input ends, and `close()` stops the server. This entry uses Node streams and runs under Node 22 or later and Bun; the package root stays free of them.

```ts
import {
  createScopeVocabulary,
  defineOperation,
  principalFromStdioLocal,
} from '@lostgradient/backchannel';
import { serveOperationMcpStdio } from '@lostgradient/backchannel-mcp/stdio';
import { z } from 'zod';

const note = defineOperation({
  name: 'notes.add',
  mcpExposable: true,
  summary: 'Add a note',
  destructive: false,
  inputSchema: z.object({ text: z.string() }),
  outputSchema: z.object({ saved: z.boolean() }),
  access: { kind: 'scoped', scopes: { kind: 'anyOf', scopes: ['notes:write'] } },
  transports: { http: false, jsonRpcHttp: false, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  invoke: async () => ({ saved: true }),
});

export async function main(): Promise<void> {
  const server = serveOperationMcpStdio({
    operations: [note],
    host: {},
    serverInfo: { name: 'notes', version: '1.0.0' },
    principal: principalFromStdioLocal(createScopeVocabulary(['notes:write'])),
  });
  await server.closed;
}
```

## Velveteen

Velveteen checks every write before it reaches a mount: a page on another site cannot post to these endpoints, even with a bearer token, and a client that sends cookies must send a matching `Origin`. Give the application and the catalog the same `publicOrigin`.

For a Velveteen application, `mountCatalog` from `@lostgradient/backchannel-mcp/velveteen` registers the catalog, MCP endpoint and discovery routes together. Supply `basePath`, `publicOrigin`, the catalog operations and host, the application's `authenticateApi` function, and `mcp.serverInfo` with an authorization profile. `externalOAuth` from `@lostgradient/mcp/oauth` accepts an issuer, token verifier and current-principal resolver; the resolver returns the Backchannel `principal` and its `delegableScopes`. `hostedOAuth` accepts the application's session callbacks, OAuth store, default scopes and descriptions, and configures its issuer when the catalog starts. The resource URL includes the application's base path; its protected-resource metadata is served at the public root. A missing grantable scope receives an OAuth challenge, while a permanent policy denial remains a catalog fault.

For MCP Apps, `mountCatalog` also accepts the optional `mcp.resources`, `mcp.toolMeta` and `mcp.defaultToolMeta`, which mean what the same-named `createOperationMcpMount` options above mean: `resources` lists the `OperationMcpResource` entries to serve, each with optional `_meta` (such as a `ui://` page's CSP) and a per-caller `authorize`; `toolMeta` attaches `_meta` to a tool's listing by operation name; and `defaultToolMeta` attaches `_meta` to every tool without a `toolMeta` entry, such as the `ui.visibility` that keeps a tool from MCP App pages. A resource's `authorize` and `text` functions see the caller's effective principal. The values are copied when you call `mountCatalog` (metadata as JSON will carry it), so later changes to your objects have no effect, though a resource's functions stay bound to your entry. A duplicate resource URI or an empty `uri`, `name` or `mimeType` throws a `RangeError` at that call.

```ts
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';

declare const options: Parameters<typeof mountCatalog>[0];

export const mounts = mountCatalog({
  ...options,
  mcp: {
    ...options.mcp,
    resources: [
      {
        uri: 'ui://equipment/page',
        name: 'equipment-page',
        mimeType: 'text/html;profile=mcp-app',
        text: '<!doctype html><title>equipment</title>',
        _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
        authorize: ({ principal }) => principal.method !== 'unauthenticated',
      },
    ],
    toolMeta: { 'equipment.lookup': { ui: { resourceUri: 'ui://equipment/page' } } },
    defaultToolMeta: { ui: { visibility: ['model'] } },
  },
});
```

An application often protects a route that is not a catalog operation, such as a WebSocket that needs `events:receive`. Declare that scope with `mcp.additionalScopes`, a name-to-description map. It requires a hosted profile (`hostedOAuth`): a prebuilt authority with `additionalScopes` makes `mountCatalog` throw a `TypeError` at the call, as does a name equal to a catalog operation's scope, a name that is empty or outside the OAuth scope pattern, or an empty or whitespace description. `mountCatalog` passes the map to the profile's `configure` and lists the catalog's scopes then the additional names in the protected-resource metadata's `scopes_supported`. Because that list is also the allow-list `requireScopes` checks, `mcp.requiredScopes` may name an additional scope. A client holds an additional scope only when the principal's `delegableScopes` lists it, and it joins a client's starting scopes only when the profile's `defaultScopes` lists it. A grant's audience stays the MCP resource URL, so the application's own route checks scopes and audience itself. If you call the profile's `configure` again (for example to list connected apps), pass the same `additionalScopes`, or the grant is described by its bare scope name.

`start()` returns `{ fetch, close, verifyAccessToken }`, plus the [device functions](#device-authorization-grant) when the authorization provides them. Capture `verifyAccessToken` by wrapping the mount's `start`, and use it on the application's own route; it resolves the verified grant or `null`, and keeps working after `close()`, which only stops `fetch`.

```ts
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';

declare const options: Parameters<typeof mountCatalog>[0];
/** The MCP resource URL tokens are issued for, such as `https://example.com/mcp`. */
declare const mcpResource: string;

const mounts = mountCatalog({
  ...options,
  mcp: { ...options.mcp, additionalScopes: { 'events:receive': 'Receive events' } },
});
const mount = mounts[options.basePath]!;
type Mounted = Parameters<typeof mount.start>[0];
let verifyAccessToken: ReturnType<typeof mount.start>['verifyAccessToken'] | undefined;
export const wrapped = {
  ...mount,
  start(mounted: Mounted) {
    const service = mount.start(mounted);
    verifyAccessToken = service.verifyAccessToken;
    return service;
  },
};
export async function mayReceiveEvents(token: string) {
  const grant = await verifyAccessToken?.(token);
  // The verifier checks the issuer and the grant, not the audience: check it here too.
  return grant?.audience === mcpResource && grant.scopes.includes('events:receive');
}
```

### Device authorization grant

A command-line client signs in with the OAuth device authorization grant of [`@lostgradient/mcp`](../mcp/README.md#device-authorization-grant): configure `deviceAuthorization` on `hostedOAuth`. The profile then carries the flag `deviceAuthorization: true`, and `mountCatalog` claims `<issuer path>/oauth/device_authorization`. A command-line client reaches it, like the token endpoint, because it sends no `Origin` and no `Cookie`, which [Velveteen's write rule](../velveteen/README.md#writes) admits. The flag is read from the object passed as `mcp.authorization`, never from what `configure` returns, because the paths are computed first. A prebuilt authority sets the flag itself; it needs `handle` to get the path, and supplies the three functions or leaves them out.

`start()` returns `lookupDeviceCode`, `approveDeviceCode` and `denyDeviceCode` beside `fetch` and `close` when the started authorization has them; every `hostedOAuth` issuer does, and without the grant they answer `null`, `'unavailable'` and `'unavailable'`. Your approval page calls them with the signed-in member's `{ subject, tenant }`. Approving also needs `stillSignedIn`, which looks their session up again before the code can be redeemed. Capture them by wrapping the mount's `start`, as above. They keep working after `close()`, which only stops `fetch`. The page must protect approve and deny like any other session action, and rate-limit user-code guesses itself.

```ts
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';

declare const options: Parameters<typeof mountCatalog>[0];

const mount = mountCatalog(options)[options.basePath]!;
type Mounted = Parameters<typeof mount.start>[0];
let device: ReturnType<typeof mount.start> | undefined;
export const wrapped = {
  ...mount,
  start(mounted: Mounted) {
    device = mount.start(mounted);
    return device;
  },
};
/** Call from a route that has authenticated the member and checked its CSRF defense. */
export async function approve(
  userCode: string,
  member: { subject: string; tenant: string; stillSignedIn(): Promise<boolean> },
) {
  return (await device?.approveDeviceCode?.(userCode, member)) ?? 'unavailable';
}
```

By default the MCP resource is `<base><basePath>/mcp`. Set `mcp.path` (for example `mcp: { serverInfo, authorization, path: '/mcp' }`) to serve it at a root-level path instead, such as `/mcp`, while the catalog stays mounted under its own `basePath`. The value is the full public path: it is not prefixed with the application base path, and it must have at least one segment, with no trailing slash, query, fragment, backslash, or `.` or `..` segment. Otherwise `mountCatalog` throws `TypeError('Invalid MCP resource path')`. The protected-resource metadata, the challenge and the audience a grant must carry follow it, so a grant for `/mcp` is accepted at `/mcp` and one for the old `<base><basePath>/mcp` is refused. In this mode MCP is served only at `path`, and the old `<base><basePath>/mcp` form answers 404. Velveteen refuses a path that overlaps another mount, the hosted issuer's `/oauth` routes or its reserved `/_remote` and `/_assets` paths when the application starts. The REST and JSON-RPC routes stay under `basePath`.

### Keeping the grant store in a Durable Object

An `OAuthStore` over a Durable Object's SQL binding exists only inside that object, so build and start the catalog there, and have the Velveteen application forward to it. Inside the object, construct the profile and call `mountCatalog` once, then pass each forwarded request to the started service:

```ts
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';

/** `basePath` is `/api`, `mcp.path` is `/mcp`, and `hostedOAuth` stores into this object. */
declare const options: Parameters<typeof mountCatalog>[0];

export function startCatalog() {
  const service = mountCatalog(options)['/api']!.start({
    publicOrigin: 'https://example.com',
    mountPath: '/api',
  });
  return (request: Request) =>
    service.fetch(request, { root: request.headers.get('x-arrived-root') === '1' });
}
```

The application declares a mount group of its own that claims the same paths and forwards, keeping how each request arrived:

```ts
/** Sends a request to the owner's Durable Object. */
declare function forwardToOwner(request: Request): Promise<Response>;

export const mounts = {
  '/api': {
    rootPaths: () => [
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/oauth/authorize',
      '/oauth/token',
      '/oauth/register',
      '/oauth/revoke',
    ],
    start: () => (request: Request, arrival?: { root: boolean }) => {
      const forwarded = new Request(request);
      // Always set it, so a client cannot choose how its request arrived.
      forwarded.headers.set('x-arrived-root', arrival?.root ? '1' : '0');
      return forwardToOwner(forwarded);
    },
  },
};
```

That list is what the object's group returns from `rootPaths('')` for an empty application base path, `mcp.path: '/mcp'` and an issuer at the origin root. With other settings, read the values from the group and copy them; device authorization adds `/oauth/device_authorization`.
