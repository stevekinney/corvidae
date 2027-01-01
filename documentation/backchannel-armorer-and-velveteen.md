# Backchannel, Armorer, and Velveteen

An application can declare an API operation or an executable tool once and choose how people and programs use it. Backchannel serves a catalog and generates clients. Armorer executes tools and speaks MCP as a server and a client. Velveteen hosts Svelte pages alongside standard Fetch services. An application composes the pieces it needs through their public exports.

The first acceptance app is an equipment catalog in a clean consumer project. A web page, a TypeScript script, and an MCP client can all look up the same asset. Interborough is a downstream adopter with its own [integration and migration spec](backchannel-clients-and-tool-approvals.md). Its product workflows put stronger demands on the packages, and their delivery has its own gates.

## Where a project can start

| A project already has | What it can add |
| --- | --- |
| A Backchannel catalog | Expose selected operations to MCP, or generate a TypeScript client. Opt into Svelte bindings when the project uses Svelte. |
| An Armorer toolbox | Serve native MCP directly. Select tools for a Backchannel catalog when the same capability also needs a web client. |
| A Velveteen app | Mount either Fetch service under a path next to its pages. The ordinary router still handles pages and layouts. |
| A remote MCP server | Import its advertised tools into Armorer using an SDK client. The remote service can be written in any language. |

## A fresh Velveteen equipment app

The starter supplies `src/server.ts`, the build generation, the Bun listener, and filesystem routing. The example adds two server tools, their public catalog declarations, one service mount and a page. Armorer’s tool definitions and Backchannel’s HTTP/MCP handlers are current APIs. `@lostgradient/backchannel-armorer`, `operationsFromToolbox`, the behavior fields, the Svelte generator and Velveteen’s `mounts` option below are proposed. Application imports such as `inventoryFor` stand for the project’s inventory and identity services.

### Define the tools once

In `src/server/tools.ts`, the app authors the input validators, descriptions, effects and execution. `inventoryFor(context)` requires trusted request authority, restricts access to the caller’s tenant and enforces permission for the requested action. The public asset ID is data. Tenant and caller identity come from the authenticated context.

```ts
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';
import { inventoryFor } from './inventory';

const asset = z.object({ assetId: z.string().min(1) });
export const equipmentItem = asset.extend({ name: z.string() });
const identity = { namespace: 'equipment', version: '1.0.0' };

export const lookup = createTool({
  ...identity,
  name: 'lookup',
  description: 'Look up an asset by ID.',
  input: asset,
  metadata: { readOnly: true },
  execute: ({ assetId }, context) => inventoryFor(context).lookup(assetId),
});

export const rename = createTool({
  ...identity,
  name: 'rename',
  description: 'Change the name of an asset.',
  input: asset.extend({ name: z.string().max(80).regex(/\S/) }),
  metadata: { mutates: true },
  execute: ({ assetId, name }, context) => inventoryFor(context).rename(assetId, name),
});

export const toolbox = createToolbox([lookup, rename]);
```

Both callbacks return the saved `{ assetId, name }`. The output validator lives next to the tools because both operations share it. Today `createTool` accepts an input validator and infers the callback’s return type. The projection needs a runtime schema for the public result.

### Choose the public operations and mount them

In `src/server/catalog.ts` the app selects pinned tool IDs, assigns public names and scopes, and declares what a client can cache or invalidate. The server-only projection reuses the input validators, descriptions and effect metadata, validates the output, and executes the original toolbox with the request’s verified identity and abort signal. A denied or failed tool call must produce a fault. Code generation can inspect these descriptors without connecting to the inventory database.

Declare which pinned tools the app publishes beside the toolbox. The same small selection can be used by a native Armorer endpoint. Each entry maps a public name to a tool ID and lists the scopes it requires. This shape is proposed. In a toolbox projection `scopes` means all listed scopes are required and compiles to Backchannel’s existing scoped access policy.

```ts
// src/server/tools.ts, alongside the two Armorer definitions
export const equipmentRead = 'inventory.equipment:read';
export const equipmentWrite = 'inventory.equipment:write';

export const equipmentTools = {
  lookup: { tool: lookup.id, name: 'equipment.lookup', scopes: [equipmentRead] },
  rename: { tool: rename.id, name: 'equipment.rename', scopes: [equipmentWrite] },
} as const;
```

```ts
import { operationsFromToolbox } from '@lostgradient/backchannel-armorer';
import { equipmentItem, equipmentTools, toolbox } from './tools';
import { toolContextForPrincipal } from './identity';

const exposed = { outputSchema: equipmentItem, mcpExposable: true } as const;

export const operations = operationsFromToolbox(
  toolbox,
  [
    {
      ...equipmentTools.lookup,
      ...exposed,
      behavior: { kind: 'read', key: ['assetId'] },
    },
    {
      ...equipmentTools.rename,
      ...exposed,
      behavior: { kind: 'command', invalidates: ['equipment.lookup'] },
    },
  ],
  { requestContext: toolContextForPrincipal },
);
```

In this two-operation catalog the only invalidation target is `equipment.lookup`. The first implementation may invalidate all lookups for the current identity scope. It must refetch an active lookup for the edited asset. If `equipment.list` is later added, include it explicitly. A remote MCP client’s successful write does not broadcast into every open browser cache. A separately declared event subscription or a fresh read supplies cross-client updates.

Register one service in the starter’s `src/server.ts`. The example assumes an application-provided request authenticator. For hosted connector sign-in, the authorization profile below selects web-session or MCP bearer authentication by route. The starter still owns the generation, listener and shutdown.

```ts
import { createOperationHandler } from '@lostgradient/backchannel';
import { createOperationMcpMount } from '@lostgradient/backchannel-mcp';
import { createApplication } from '@lostgradient/velveteen/server';
import { operations } from './server/catalog';
import { authenticateRequest, inventory } from './server/inventory-host';

const application = await createApplication({
  publicOrigin: 'https://equipment.example.com',
  generation,
  mounts: {
    '/api': () =>
      createOperationHandler({
        host: inventory,
        authenticate: authenticateRequest,
        operations,
        mounts: [createOperationMcpMount({ serverInfo: { name: 'equipment', version: '1.0.0' } })],
      }),
  },
});
```

The typed client calls `/api/jsonrpc`. An MCP client connects to `/api/mcp`, uses `tools/list` to discover `equipment.lookup` and `equipment.rename`, and calls either through `tools/call`. Both use the same dispatch and access policies. A reader can look up `CAM-7`. An editor with the write scope can rename it. A reader's attempted rename produces no write.

### Generate the bindings and write the page

Point the proposed generator at the equipment catalog snapshot. An app-owned `generate:equipment` script would write the transport-independent client, its Fetch entry and `src/lib/generated/equipment.svelte.ts`. The current `createOperationClientSources` generator covers TypeScript output. The Svelte target emits a scope provider and the typed bindings used here, importing shared read/command implementations. Generated code contains names, types, keys and invalidation targets. It includes no toolbox, inventory driver or credentials.

```ts
// Inferred usage from the generated equipment.svelte.ts entry.
const item = useEquipmentLookup(host, () => ({ assetId: 'CAM-7' }));
// item.data: { assetId: string; name: string } | undefined
const rename = useEquipmentRename(host);
rename.mutate({ assetId: 'CAM-7', name: 'Studio camera' });
```

In `src/routes/+layout.svelte`, create one client and cache per authenticated scope. Its `+layout.server.ts` returns `catalogScope` (an opaque, non-secret principal/tenant/authorization-revision identifier) and `canRename` from the verified session. When the scope changes, teardown releases the old cache and observers. This small page loads the record in the browser. To render the record during SSR, seed that same scoped key using the requesting user's `event.fetch` and hydrate it without a second read.

```svelte
<script lang="ts">
  import type { LayoutProps } from './$types';
  import { EquipmentProvider } from '../lib/generated/equipment.svelte.ts';
  let { data, children }: LayoutProps = $props();
</script>

{#key data.catalogScope}
  <EquipmentProvider baseUrl="/api" scope={data.catalogScope}>
    {@render children()}
  </EquipmentProvider>
{/key}
```

In `src/routes/equipment/[assetId]/+page.svelte`, pass the route parameter as a getter. The query follows navigation and discards superseded responses. Submitting the form executes the command. Success invalidates the declared lookup, which supplies the authoritative name. A pending or ambiguous command is never automatically replayed on reconnect.

```svelte
<script lang="ts">
  import type { PageProps } from './$types';
  import {
    getCatalogHost,
    useEquipmentLookup,
    useEquipmentRename,
  } from '../../../lib/generated/equipment.svelte.ts';

  let { params, data }: PageProps = $props();
  const host = getCatalogHost();
  const item = useEquipmentLookup(host, () => ({ assetId: params.assetId }));
  const rename = useEquipmentRename(host);

  function save(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name');
    if (typeof name === 'string') rename.mutate({ assetId: params.assetId, name });
  }
</script>

{#if item.data?.assetId === params.assetId}
  <h1>{item.data.name}</h1>
  {#if data.canRename}
    {#key params.assetId}
      <form onsubmit={save}>
        <label>New name <input name="name" required /></label>
        <button disabled={rename.isPending}>Rename</button>
      </form>
    {/key}
    {#if rename.isError}<p role="alert">
        Couldn’t confirm the rename. Check the current name.
      </p>{/if}
  {/if}
{:else if item.isError}
  <p role="alert">Couldn’t load this equipment.</p>
{:else}
  <p role="status">Loading equipment…</p>
{/if}
```

A list page can use a generated pagination attachment if its contract declares pages and a cursor. This detail page needs a read and a user-triggered command. An app with only Backchannel operations can skip toolbox projection. An app with only an Armorer toolbox can serve native MCP with the proposed Velveteen registration `mounts: { '/mcp': () => createMCP(publicTools) }`.

## Package boundaries

| Owner | What belongs there | How a consumer uses it |
| --- | --- | --- |
| Backchannel | Operation names, input/output/event schemas, access, dispatch, faults and declared behavior. The snapshot is the code-generation input. | Serve native operations alone. Generate a browser-safe typed client with injectable transport and a fetch convenience entry. Add an operation and regenerate without adding a route. |
| Backchannel’s optional Svelte target | Typed reactive queries, commands, pagination and supported subscriptions. Scope cache keys to caller and arguments. Honor cancellation, SSR hydration, and disposal. Attachments can lease observation or load another page as a sentinel becomes visible. | Use a generated read with a reactive input getter. Opt into markup-free Svelte bindings independently of Velveteen or a component library. Plain client imports have no Svelte dependency. |
| Armorer | Versioned tools, Standard Schema input, toolbox policy and execution context, rich results, native MCP serving and remote tool import. | Run a toolbox locally, serve it at its own MCP endpoint, or consume a remote MCP endpoint as Armorer tools. A tool can be useful with Armorer alone. |
| Backchannel–Armorer integration | A server-only projection of selected tool versions into ordinary Backchannel operations. Reuse input validation, descriptions and effect metadata. Require explicit public names, result schemas, access and faithful fault handling where the tool cannot supply them. | Select one tool or an explicit toolset. Validate the selection at startup. Execute through the original toolbox so a public alias cannot bypass policy. |
| Velveteen | A prefix mount for Fetch handlers beside its existing filesystem router. Own routing, request propagation and service lifetime. Use the same mount for incoming network requests and server-side `event.fetch`. | Serve just pages, add a Backchannel handler, mount a native Armorer MCP endpoint, or combine them. The framework core imports none of these providers. |

`@lostgradient/backchannel-mcp` already exposes catalog operations to MCP and dispatches back into the catalog. Armorer already has `createMCP` and `fromMcpClientTools`. Velveteen’s request hook can dispatch a Fetch handler today. The hosting change removes the repeated prefix matching, forwarding, scope propagation and shutdown code an app would otherwise write. Backchannel’s `createOperationClientSources` already emits TypeScript. Portable outputs, behavior-aware Svelte generation and the selected-tool projection are the package work. See the [handler][handler], [catalog MCP adapter][catalog-mcp], [generator][generator-public], [Armorer MCP exports][native-mcp] and [Velveteen server hooks][velveteen-hooks].

The shared contract is the wire input, output, description and declared effects. Today Backchannel expects a Zod object for operation input and validates its output. Armorer can also accept a Standard Schema validator paired with an explicit JSON Schema. For the first slice, project ordinary JSON tools whose runtime validator and wire schema agree. Reuse the tool’s schema and execution path. Reject an unsupported shape at startup, including a transform that would run twice. An app declares only the public details the tool cannot supply, such as exposure, access or a narrower result. Native MCP remains available for rich toolbox capabilities.

## MCP interoperability

MCP is an independently supported interface. Keep catalog-to-MCP support in `@lostgradient/backchannel-mcp`. Weft and other hosts own their domain tools and the choice of operations to expose. An SDK client must be able to initialize, discover and call tools on a headless install. A native Backchannel operation can be exposed without Armorer. An Armorer toolbox can serve tools, prompts, resources and rich MCP results without Backchannel. An Armorer MCP client can import a Backchannel endpoint. Velveteen is optional in all three cases.

- For catalog tools, use operation-level exposure, authenticated dispatch, input validation, declared output schema and typed error results. Carry `readOnlyHint` for a declared read, `destructiveHint` for a destructive operation, and idempotency only where the producer can guarantee it. Today the adapter marks only eligible subscriptions as read-only. An ordinary unary lookup is the regression case. Test both supported protocol eras with the official SDK and an Armorer import.
- Preserve structured content and the negotiated capabilities of each server. For a native toolbox test an ordered rich result, a resource and a prompt. Preserve native cancellation, elicitation or Tasks where supported. A catalog projection accepts a representable result and declares what happens on policy interruption. Unsupported results fail explicitly. Capabilities and policy remain enforced at execution.
- MCP Apps are optional resource consumers. A host may register a `ui://` resource, attach its metadata to the opening tool, and restrict its bridge to allowed tools. Ordinary MCP clients can use the same server without rendering any panel. An inspector or smoke run checks the published tool descriptions and schemas against real calls.

### Remote servers and Protokit

There are two roles. As a **client**, Armorer already imports a configured remote Streamable HTTP endpoint via its public `armorer/tool-sources` entry. An app can supply a bearer credential by reference, or configure `authentication: { type: 'oauth', scope: 'inventory.equipment:read' }` with per-user token storage, the redirect callback and consent handling. When OAuth is required, finish the authorization callback with `completeToolSourceAuthorization` and retry loading. Tools remain executable while the source is connected. Selecting remote tools for a public Backchannel catalog is a separate, explicit projection. External scopes and tokens belong to that remote audience. See [Armorer tool sources][tool-sources].

```ts
import { createToolbox } from 'armorer';
import { loadToolSource } from 'armorer/tool-sources';

const source = await loadToolSource(
  {
    id: 'equipment',
    kind: 'mcp',
    transport: {
      type: 'http',
      url: equipmentServerUrl,
      authentication: { type: 'bearer', credential: 'equipment-api' },
    },
  },
  { resolveCredential: ({ credential }) => credentials.get(credential) },
);

try {
  const equipment = createToolbox(source.tools);
  const result = await equipment.execute({
    name: 'equipment.lookup',
    arguments: { assetId: 'CAM-7' },
  });
  // Consume the result while the source is connected.
} finally {
  await source.close();
}
```

As a server the equipment catalog already speaks MCP over HTTP. To let a hosted client find the issuer and sign in, add the protected hosting profile below. On the client side, removing a saved connector closes its connection. The grant remains valid until expiry or revocation at its issuer. See the [MCP authorization specification][mcp-auth-spec].

A disposable local check at `84f50eabb7` served both names as native Backchannel catalog operations on a real loopback HTTP listener. Armorer’s public tool-source API discovered them, read the asset, was denied the rename with a reader credential, and renamed and reread it with an editor credential. The fixture recorded one write. The experiment exercised the existing HTTP server and client. The tool projection, generated Svelte bindings, Velveteen mount and public HTTPS/OAuth scenario remain proposed.

### Shared browser sign-in

Ship `@lostgradient/credentials/browser-sign-in` as an optional server-side Fetch service. A fresh app supplies its public origin, registered OpenID Connect provider, durable storage, and account and workspace policy. The service supplies sign-in, the callback, session resolution and sign-out. Velveteen hosts it next to the page routes. The same service can run under Bun alongside a standalone Armorer MCP host. Each application has its own provider registration, cookie name and session storage namespace. Applications can share an upstream identity provider for single sign-on.

This is the proposed Equipment server entry. `equipmentCatalog` contains the application's host and operations. `equipmentGrants` contains the MCP issuer’s stores, scope descriptions and defaults from the next section. The optional Backchannel adapter projects a live browser session into a catalog principal and enforces cookie-authenticated API write policy. An app that only needs web sign-in mounts just `/auth`.

```ts
import { createBrowserSignIn } from '@lostgradient/credentials/browser-sign-in';
import { oidc } from '@lostgradient/credentials/providers';
import { browserSessionAuthenticator } from '@lostgradient/credentials/browser-sign-in/backchannel';
import { hostedOAuth } from '@lostgradient/mcp/oauth';
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';
import { createApplication } from '@lostgradient/velveteen/server';

const browser = createBrowserSignIn({
  publicOrigin,
  storage,
  workspaceId,
  provider: oidc({ issuer, clientId, clientSecret }),
  resolveAccount: accounts.forExternalIdentity,
  resolveMembership: accounts.currentMembership,
});

const authorization = hostedOAuth({
  ...equipmentGrants,
  identity: {
    session: browser.currentSession,
    signIn: browser.startSignIn,
    principalForGrant: accounts.currentMembership,
  },
});

const application = await createApplication({
  publicOrigin,
  generation,
  mounts: {
    '/auth': () => browser,
    ...mountCatalog({
      ...equipmentCatalog,
      publicOrigin,
      basePath: '/api',
      authenticateApi: browserSessionAuthenticator(browser),
      mcp: { serverInfo: { name: 'equipment', version: '1.0.0' }, authorization },
    }),
  },
});
```

`forExternalIdentity` maps the verified issuer and subject to a stable application account. Provisioning and linking are application policy. Equal email addresses never silently merge accounts. `currentMembership({ subjectId, workspaceId })` returns current authority, including the scopes the user may delegate, or denies access. The example binds one workspace at deployment. An app offering a workspace switch checks membership and changes the session binding before starting fresh consent. An app with an existing login can supply its session and sign-in functions directly to the MCP issuer.

At `/auth/sign-in`, create an expiring, browser-bound login transaction with a validated same-origin return destination. Use an established OpenID Connect client for authorization code with S256 PKCE, state, nonce and verified issuer, signature, audience, subject and expiry. `/auth/callback` consumes that attempt once, resolves the account and creates a fresh opaque session. Ship the transaction and session stores on the existing durable storage interface. Store only a verifier for the cookie credential. The production cookie is host-only, `Secure`, `HttpOnly` and `SameSite=Lax`. `POST /auth/sign-out` checks origin and CSRF, revokes the session in shared storage and clears the cookie. Concurrent tabs have independent login attempts. [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) and [openid-client](https://github.com/panva/openid-client)

A protected Velveteen page can redirect a signed-out navigation through `browser.startSignIn`. On a signed-in request, the server load or hook uses `browser.currentSession(request)`. Only safe display and workspace data go to the page. An unauthenticated JSON-RPC request gets a protocol refusal. Cookie-authenticated JSON writes keep their origin and CSRF checks. Keep session tokens and the server-only consent binding out of page data and diagnostics. Private pages render per request.

MCP consent authorizes a particular connector to act for the person. Claude opens the equipment issuer’s `/oauth/authorize` with its own client ID, redirect, challenge, resource and requested scopes. Validate that request. If the browser is signed out, resume it after the app's OIDC callback using a server-controlled continuation. An existing session goes straight to consent. Show the client, user, workspace, resource and requested permissions. Approval consumes a single-use transaction tied to that session, subject and workspace and rechecks delegable scopes. Denial issues no code. The connector exchanges its code and verifier for an access token addressed to `/api/mcp`. The upstream provider tokens and the app's browser cookie stay outside that exchange. An MCP call requires its own bearer grant, even if a browser happens to send a cookie. [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)

The grant carries the durable subject, workspace, client, resource and consented scopes through code exchange, refresh and tool dispatch. Loss of membership denies further access. Ordinary sign-out ends the browser session and makes its pending consent unusable. An approved connector grant has its own lifetime. Disconnecting a grant in Connected apps revokes the credentials and closes the streams for that approval. Other grants, including grants to the same client, and the browser session continue independently. With an external MCP issuer, that issuer owns connector consent and revocation. A deployment using the same upstream identity provider still maps each external grant to current app membership.

Port Protokit’s opaque sessions, cookie and sign-out tests, per-tab single-use login flows, callback tests and account-linking race cases. Generalize its Google configuration into a trusted OIDC provider configuration. Its OAuth package already accepts a durable subject and an opaque consent binding, and its web app already renders consent and lists and revokes connected clients. Use a server-only binding distinct from the bearer cookie. Carry the workspace through transaction, code, token family and revocation storage, and scope Connected apps to the same account and workspace. [Protokit sessions][proto-web-session], [Google sign-in][proto-login], [consent bridge][proto-bridge] and [connected apps][proto-connections]

### Connected apps and grant revocation

Ship an optional Connected apps feature with the MCP OAuth issuer. The issuer owns the grants and their enforcement. Its Backchannel entry exports the operation collection `connectedAppsOperations` and a Fetch handler. Its browser-safe Svelte entry exports the generated bindings and provider. An optional Cinder-based UI entry renders the settings screen using those same bindings. The package generates and tests the bindings against its own catalog. Neither app has to maintain a copy of the contract.

In the fresh Velveteen app, reuse the `browser` and `authorization` instances from the sign-in example. Add one sibling to the starter's mount map. `applicationMounts` below already serves sign-in and the equipment catalog.

```ts
import { createConnectedAppsHandler } from '@lostgradient/mcp/oauth/backchannel';
import { createApplication } from '@lostgradient/velveteen/server';

const application = await createApplication({
  publicOrigin,
  generation,
  mounts: {
    ...applicationMounts,
    '/account-connections': () => createConnectedAppsHandler({ authorization, browser }),
  },
});
```

In `src/routes/settings/connected-apps/+page.svelte`, use the non-secret `catalogScope` that the authenticated server layout derives from the account, workspace and authority revision. The component creates its scoped provider, reads the metadata, and confirms and submits a disconnect. A host with its own heading may supply `aria-labelledby`.

```svelte
<script lang="ts">
  import type { PageProps } from './$types';
  import { ConnectedApps } from '@lostgradient/mcp/oauth/ui';
  let { data }: PageProps = $props();
</script>

<svelte:head><title>Connected apps</title></svelte:head>
<ConnectedApps baseUrl="/account-connections" scope={data.catalogScope} />
```

| Backchannel operation | Public binding from `@lostgradient/mcp/oauth/svelte` | Contract |
| --- | --- | --- |
| `connectedApps.list({})` | `useConnectedAppsList(host)` | One entry per live consent grant for this signed-in person and active workspace. Each includes a public `grantId`, sanitized registered client name and identifier, resource, approval time, and permission descriptions with approved scopes and current availability. Use the consent vocabulary and current dispatch policy. Record-level access checks still apply on each call. |
| `connectedApps.revoke({ grantId })` | `useConnectedAppsRevoke(host)` | Revoke that one owned grant and return `{ grantId, status: 'revoked' }` after the durable commit. Repeating it for an already revoked, owned grant has the same outcome. Foreign and unknown IDs give the same not-found result. |

A custom screen creates a host from the shipped provider and can call `await revoke.mutateAsync({ grantId })` after confirmation. The command invalidates the active list. A failed or ambiguous call refetches before showing success. The component clears its list, open details and pending confirmations on a scope change. Sessions, codes, token values, token hashes and refresh-family identifiers stay on the server.

The handler derives the subject and workspace from a current human session and applies the browser write guard to revoke. Both operations are private, served with `Cache-Control: private, no-store`, and declare `mcpExposable: false`. A normal member may inspect and withdraw their own consent. A workspace administrator gets the same personal view. An API key, connector bearer token or anonymous local caller cannot act as that person.

Create an opaque, non-secret `grantId` when an approval commits, together with its code. Bind it to the issuer, subject, workspace, OAuth client, resource and approved scopes. An independent consent gets a new ID, including another consent by the same user for the same client. The list can show a live grant while its first code is still redeemable. Its approval time and any grant expiry come from the grant record. A token refresh does not change the displayed approval time. Use a safe fallback for untrusted or missing client labels.

Code exchange, refresh, new tool calls and private stream delivery check the same durable grant. Revoking the grant prevents its unexchanged codes and current or racing refresh families from yielding usable credentials. Target post-commit stream closure to that grant across instances, and recheck durable authority before private output even if a notification is lost. Fresh consent can create a new grant. It cannot revive the revoked one.

Protokit’s current inventory groups live token rows by user and client, reports the earliest token expiry, and revokes the pair’s tokens and codes. Its live-stream notification carries only a user ID. Port the sanitized client metadata, CSRF-protected management, code invalidation and post-commit tests. Add the durable grant, workspace-bound list and grant-specific enforcement and stream notification. With an external issuer, offer the list or disconnect only when its management API supports the corresponding guarantee. Otherwise show the configured issuer’s management destination when available. OAuth token revocation alone does not supply a grant inventory. [Protokit inventory][proto-connections], [stream notification][proto-grant-channel] and [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009.html#section-2.1)

### Sign-in from Claude and ChatGPT

A fresh Velveteen app that already has the equipment tools, catalog and user login adds this one server-side registration. It replaces the simpler `/api` mount above. `mountCatalog`, `hostedOAuth` and `externalOAuth` are proposed public APIs. Protokit already exports `createPostgresOAuthStores(database, schema)`. Its schema factory lets an app choose its user ID type and table prefix. Install those OAuth tables once through the app’s normal database migrations.

The shared authorization module, `src/server/connector-authorization.ts`, also works in a standalone Armorer service.

```ts
import { hostedOAuth } from '@lostgradient/mcp/oauth';
import { createPostgresOAuthStores } from '@lostgradient/mcp/oauth/postgres';
import { equipmentRead, equipmentWrite } from './tools';
import { accounts, database, oauthTables } from './services';

export const equipmentOAuth = hostedOAuth({
  identity: {
    session: accounts.currentSession,
    signIn: accounts.startSignIn,
    principalForGrant: accounts.principalForGrant,
  },
  stores: createPostgresOAuthStores(database, oauthTables),
  defaultScopes: [equipmentRead],
  scopeDescriptions: {
    [equipmentRead]: 'View equipment in your workspace',
    [equipmentWrite]: 'Rename equipment in your workspace',
  },
});
```

```ts
import { createApplication } from '@lostgradient/velveteen/server';
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';
import { operations } from './server/catalog';
import { equipmentOAuth } from './server/connector-authorization';
import { accounts, inventory } from './server/services';

const application = await createApplication({
  publicOrigin: 'https://equipment.example.com',
  generation,
  mounts: mountCatalog({
    basePath: '/api',
    publicOrigin: 'https://equipment.example.com',
    operations,
    host: inventory,
    authenticateApi: accounts.authenticateRequest,
    mcp: {
      serverInfo: { name: 'equipment', version: '1.0.0' },
      authorization: equipmentOAuth,
    },
  }),
});
```

`operations` is the same catalog the Svelte client uses. The scope descriptions are the text a person sees at consent. Each key must match an exposed access policy, and any default grant must be a subset of the supported scopes. This variant uses an app's existing login. The shared browser library above supplies the first two functions for a fresh app. `session` identifies the signed-in user, chosen tenant and a session binding for consent. `signIn` starts login with a validated return destination. `principalForGrant` resolves the subject’s current delegable permissions in the bound tenant. The engine binds the grant to the subject, client, tenant, resource and approved scopes. On every call, that grant and current membership both limit the effective permissions.

The single registration owns `/api` once. It dispatches `/api/jsonrpc` using the app’s existing web auth and write guard, and `/api/mcp` using a bearer token for the canonical equipment resource. It also contributes the exact public discovery and issuer routes below to Velveteen’s mount map. They share one service lifetime. Other `/.well-known` entries and page routes remain available to the application. Public URLs are built from the configured origin, regardless of internal prefix stripping or proxy host headers.

| Public address on the equipment origin | Purpose |
| --- | --- |
| `/api/mcp` | Streamable HTTP endpoint supplied to both hosted clients. A missing or invalid token gets HTTP 401 with a `WWW-Authenticate: Bearer` challenge pointing to the resource metadata URL. |
| `/.well-known/oauth-protected-resource/api/mcp` | Advertises `https://equipment.example.com/api/mcp` as the protected resource, its authorization server, and its supported scopes. |
| `/.well-known/oauth-authorization-server` | For the built-in issuer, advertises the actual authorization, token, registration and revocation endpoints, `S256` and supported client authentication methods. |
| `/oauth/authorize` and consent actions | Use the app’s existing login. The supplied consent page names the requesting client, workspace and permissions. Approve and deny are bound to one transaction and CSRF token. |
| `/oauth/token`, `/oauth/register` and `/oauth/revoke` | Handle code exchange, refresh, dynamic client registration and revocation. OAuth access and refresh tokens belong to the connector. The Svelte page uses its ordinary session. |

An app that has an OAuth authorization server changes only the authorization option. With this option the equipment host serves resource discovery and advertises the external issuer. The issuer owns its authorization and token endpoints, registration, consent and refresh. Its client configuration must support authorization code with `S256` and the exact equipment audience. The verifier validates issuer, resource and expiry via verified JWTs or authenticated introspection, then maps the token subject to current local authority.

```ts
// The authorization property inside mcp above.
const authorization = externalOAuth({
  issuer: 'https://login.example.com',
  verifyAccessToken: accounts.verifyConnectorToken,
  resolvePrincipal: accounts.principalForGrant,
});
```

**Connecting Claude.** Supply the full HTTPS `/api/mcp` URL as a custom web connector, choose OAuth sign-in, and register automatically or use a compatible published client identity. If the administrator pre-registers a client, its exact redirect URI is `https://claude.ai/api/mcp/auth_callback`. The person signs in to Equipment and authorizes Claude. The service must be reachable from Anthropic’s cloud. [Claude custom connector setup][claude-hosted]

**Connecting ChatGPT.** Supply the same URL in the custom MCP configuration and select OAuth. Use client metadata documents (CIMD), dynamic registration or a pre-registered client as supported by the issuer. Register the exact redirect URI displayed in the connection’s management page. It can be stable or specific to that connection. For a stable eligible client, the issuer must advertise RFC 9207 support and return the matching `iss` on successful and error redirects. Select a workspace that permits custom write actions to exercise rename. [ChatGPT authentication][chatgpt-hosted]

**Permission changes.** Publish `_meta.securitySchemes` for each tool from its actual access policy. `equipment.lookup` advertises `inventory.equipment:read` and `equipment.rename` advertises `inventory.equipment:write`. An omitted scope request starts with read access. If a reader’s token lacks write, no tool callback runs. At the HTTP authorization boundary signal insufficient scope with a 403 challenge. For an admitted MCP tool call, a grant that can be upgraded produces an error result with `_meta["mcp/www_authenticate"]` carrying the resource metadata URL, missing scope, `error="insufficient_scope"` and a human-readable `error_description`. That lets ChatGPT present its linking UI. A user without permission to rename gets a policy denial. No amount of OAuth consent grants that user a new application role. Keep the existing JSON-RPC fault semantics. [ChatGPT tool-level linking][chatgpt-hosted]

| Owner | What to bring over from Protokit |
| --- | --- |
| Optional MCP OAuth library shared by Backchannel and native Armorer hosting | Port the protected-resource metadata and challenges, vetted public client metadata lookup, exact redirect matching, registration, `S256`, resource-bound code exchange, refresh-token rotation/replay handling, revocation, request limits and their tests. Keep the published `@lostgradient/mcp/oauth` and `/oauth/postgres` boundaries where practical. Start with a client authentication method actually supported by the issuer. Protokit’s CIMD path accepts public clients using `none`. It does not implement `private_key_jwt`. [OAuth handlers][proto-oauth], [CIMD validation][proto-cimd], [HTTP serving][proto-http] |
| Optional built-in issuer and default consent page | Port transaction, client, code and token stores, the Postgres implementation and its conformance suite, and the server-rendered consent view. Supply the view by default with an optional branding hook. Support existing application login and explicit tenant binding. Protokit’s current omitted-scope behavior grants all advertised scopes, so replace that default with the app’s declared starting scopes. [Store contracts][proto-stores], [Postgres implementation][proto-pg], [consent view][proto-consent], [current scope default][proto-scope-default] |
| Backchannel MCP integration | Derive advertised scopes, per-tool schemes and recoverable scope challenges from the existing catalog. Retain Armorer execution and application access checks. A generic forbidden fault can also mean a permanent domain denial; only a grantable missing scope should prompt relinking. |
| Velveteen integration | Port the route grouping and lifecycle idea from Protokit’s SvelteKit mount to the Fetch-service interface. Register metadata at the public root automatically. Keep provider-specific code in the optional integration. The app supplies its identity, storage and public origin. [Protokit mount][proto-sveltekit] |

The first release gate exercises both grants in a production-built app using a real OAuth client. Start with only the MCP URL and supported registration settings. Complete sign-in and consent, invoke lookup, verify a denied rename left inventory unchanged, then grant write to an eligible editor and observe the saved name. Also verify a wrong-resource token is rejected, revoked membership cannot be used through an existing grant, and refresh/revocation survive restart. The hosted-client gate repeats linking, the actual tool calls and disconnection in Claude and ChatGPT against a reachable public HTTPS deployment. Verify revoking a grant at the issuer stops further use. Protokit’s SDK, Inspector and deployed OAuth smoke tests cover complementary checks; its connector guide identifies the two hosted sign-ins as manual evidence. [Protokit connector tests][proto-connectors]

The Protokit probes to port are `bun run test:connector:inspector`, `bun run test:deployed-smoke -- https://HOST` and `bun run test:deployed-oauth -- https://HOST` from its repository root. Parameterize the public MCP path and scope names so the equipment app can test `/api/mcp` against its own origin. The deployed OAuth probe checks registration and endpoint behavior. A successful hosted sign-in also requires an actual user consent and tool call in each client.

A disposable SDK test at Corvidae `84f50eabb7` confirmed that a supplied `_meta.securitySchemes` survives `tools/list` in both supported protocol revisions. In both, a scope-denied `tools/call` returned the expected structured `Forbidden` fault and lacked the tool-level OAuth challenge. This identifies the exact Backchannel integration work. Hosted Claude and ChatGPT sign-in remain acceptance tests for the proposed implementation.

### Serve the toolbox directly from Armorer

Claude and ChatGPT connect to the same MCP URL whether a Backchannel catalog or an Armorer toolbox handles the calls. Each connector gets its own client-bound grant. The native equipment service can reuse the same issuer, account login, consent renderer, stores and named scopes. Keep the public resource URL stable when changing which implementation serves it. Deploying at a different resource URL requires a grant for that audience.

In the standalone app, `server/tools.ts` contains the original Armorer definitions and `equipmentTools` selection above. `server/connector-authorization.ts` exports the same `equipmentOAuth` used by the Velveteen app. Those modules and their identity/database imports must load independently of either framework. The server’s entry point is just Bun.

```ts
import { createToolboxMcpHandler } from 'armorer/mcp/http';
import { equipmentTools, toolbox } from './server/tools';
import { equipmentOAuth } from './server/connector-authorization';
import { toolContextForPrincipal } from './server/identity';

const endpoint = await createToolboxMcpHandler(toolbox, {
  resource: new URL('https://equipment.example.com/api/mcp'),
  serverInfo: { name: 'equipment', version: '1.0.0' },
  tools: Object.values(equipmentTools),
  authorization: equipmentOAuth,
  requestContext: toolContextForPrincipal,
});

const listener = Bun.serve({
  port: 3000,
  fetch: (request, server) =>
    endpoint.fetch(request, { peerAddress: server.requestIP(request)?.address }),
});
```

`armorer/mcp/http` and `createToolboxMcpHandler` are proposed. This small, optional entry combines Armorer’s existing `createMCP` with the shared HTTP/OAuth host. `tools` is an allowlist of pinned IDs, public names and required scopes. The handler validates it at startup, including missing tools or duplicate public names. For this selection only `equipment.lookup` and `equipment.rename` are callable. Each allowed invocation uses the original toolbox and its policy with the verified Armorer request context. Native MCP results, cancellation, and deliberately registered prompts, resources and Tasks keep their native behavior. A protected resource, prompt or continuation needs its own access decision. When stopping the service, stop accepting connections and close the endpoint so active MCP work and HTTP streams settle. The immediate peer address lets the HTTP layer apply its configured trusted-proxy policy.

The shared host owns the OAuth/discovery routes in the preceding table and emits consent as an HTML `Response`. The app can redirect to its existing account service for sign-in. A branded consent renderer is optional. The built-in issuer is optional as well; `externalOAuth` selects an existing compatible issuer. Bun can sit behind the same HTTPS reverse proxy. The standalone service needs no web application router, Svelte application build, catalog, or generated client.

**Current native behavior.** `await createMCP(toolbox)` already returns a Fetch handler and `close()`. With the tool definitions in this spec it publishes `lookup` and `rename`. The dotted names are the equipment app’s explicit aliases. In a disposable Bun loopback check, the official SDK client listed both bare names, saw the lookup’s read-only hint, renamed an in-memory asset and read back each saved name in both supported protocol revisions. This verifies native tool dispatch over HTTP. [Native registration and execution][native-server]

**Integration to implement.** The SDK’s `mcp.fetch(request, { authInfo })` accepts identity supplied by the host. Today the native toolbox executor forwards execution and protocol context; it does not construct `ToolRequestContext` from a verified grant or enforce OAuth tool scopes. Add that step inside the protected native dispatch before invoking the pinned toolbox entry. Keep the connector’s `clientId` distinct from the user, tenant and grant. Do not expose a bearer credential to a tool callback. Advertise `_meta.securitySchemes` through Armorer’s existing metadata hook and emit the shared insufficient-scope challenge only for grantable permission. For input rounds and task reads, resumes and cancellation, bind ownership to the authenticated grant, subject and tenant as well as the client; recheck current authority before returning private output. This permits two users of the same Claude or ChatGPT OAuth client to use the service concurrently. [Native tool configuration][native-tools], [execution path][native-server], [MCP task ownership][native-tasks]

The acceptance app installs Armorer and the optional shared auth/HTTP packages without Backchannel or Velveteen. Start its real listener, verify discovery and consent through the public address, then invoke both tools under two distinct workspace identities. A read-only grant can look up its own workspace’s asset and a refused rename leaves it unchanged. A write grant for an eligible editor renames it. Exercise lost membership, revocation, and cross-user continuation isolation when continuations are enabled. Compare the native and catalog endpoints using the same connector contract tests; record separate hosted-client sign-ins and calls on the standalone deployment before claiming Claude and ChatGPT interoperability.

### API keys for equipment automation

A warehouse sync job needs to read equipment without a human sitting at a sign-in screen. It sends `X-API-Key` to `/api/jsonrpc`. The browser keeps its session and the hosted MCP connector keeps its OAuth grant. All three reach the same equipment operation, its scope check and its tenant-restricted inventory service. A key identifies a service account and limits what that account may do.

**Existing support.** Velveteen’s `+server.ts` routes receive a Fetch `Request`. Its `handle` hook and request-local `event.locals` already support attaching a verified caller. Backchannel exports a Fetch-compatible authenticator, a constant-time key verifier, an authoritative per-key resolver and an in-memory rotating store. A server with an existing key directory can use it today.

```ts
import { createOperationHandlerAuthenticator } from '@lostgradient/backchannel';
import { equipmentRead, equipmentWrite } from './tools';
import { serviceAccounts } from './accounts';

export const authenticateKey = createOperationHandlerAuthenticator(
  { resolveApiKeyPrincipal: serviceAccounts.resolveApiKeyPrincipal },
  { additionalScopes: [equipmentRead, equipmentWrite] },
);
await authenticateKey.ready;
```

`serviceAccounts.resolveApiKeyPrincipal` is application code. It returns a distinct verified API-key principal or `null`. The handler recognizes the app’s explicit package scopes. Static `apiKeys` share a subject; the rotating store supports distinct subjects, overlap, expiry and revocation within one process. Its administration uses the secret itself and its in-memory records retain the presented key. A durable store should use separate public credential IDs and verifiers. A workspace-aware integration must attach the trusted current workspace after verification; the existing API-key principal copy preserves method, subject, claims and scopes. [Verifier and precedence][key-verifier], [principal construction][key-principal], [rotating store][key-store], [Velveteen request hooks][key-hooks]

Ship a reusable server library with `@lostgradient/credentials/api-keys` as its proposed entry. It owns the credential format, verifier, durable records, indexes, expiry, rotation, revocation and Fetch authentication. Move the reusable verification primitives from Backchannel into this package and have Backchannel consume them. An app supplies its existing storage and account policies. The library implements the entire key store. Velveteen, Backchannel and Armorer are optional consumers.

```ts
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { accounts, storage } from './server/services';

const apiKeys = createApiKeys({
  storage,
  resolveAuthority: accounts.currentServiceAccountAuthority,
  authorizeManagement: accounts.authorizeKeyManagement,
});
const authenticateApi = apiKeys.withSession(accounts.authenticateRequest);

const mounts = mountCatalog({
  basePath: '/api',
  publicOrigin: 'https://equipment.example.com',
  host: inventory,
  operations,
  authenticateApi,
  mcp: { serverInfo: { name: 'equipment', version: '1.0.0' }, authorization: equipmentOAuth },
});
```

Use the existing `@lostgradient/storage` interface. A single-host Bun app can supply `new BunSQLiteStorage('./equipment.sqlite')`. Instances deployed on separate hosts can share a `PostgresStorage` pointed at the same primary. The library owns its namespace and writes key records and listing indexes together. Use conditional batches to fence concurrent lifecycle changes and read committed key state on each verification. The durable configuration must reject a backend that cannot support these guarantees. See the [storage contract](../packages/storage/src/interface.ts), [Bun SQLite driver](../packages/storage-bun-sqlite/README.md) and [Postgres driver](../packages/storage-postgres/README.md).

The same library exports `issue`, `list`, `rotate` and `revoke` on the configured instance. An admin endpoint or CLI passes its authenticated actor to each call. The library asks `authorizeManagement` whether that actor may perform the requested action for the target workspace and service account, including the requested grants. A denial ends the call before any secret is issued or state changed. For example, an authorized admin action can issue the warehouse job's credential with this one call.

```ts
const { id, secret } = await apiKeys.issue(actor, {
  label: 'Warehouse sync',
  workspaceId: warehouse.id,
  subject: 'warehouse-sync',
  scopes: [equipmentRead],
});
```

Deliver `secret` to the operator once. Subsequent management calls use the public `id`. Lists contain only metadata. The app owns its service-account permission model and can use the packaged settings screen, build its own screen, or call the service from a CLI.

In an ordinary Velveteen endpoint the same verifier can be called as `await authenticateApi(event.request)`. Return a refusal `Response` directly. With a verified caller, require the endpoint’s scope and query inventory for the caller’s workspace. Multiple protected endpoints can share a route-scoped `handle` hook that puts only this verified caller in `locals`. For a catalog operation, its existing access policy already declares the required scope.

| Surface | How it authenticates |
| --- | --- |
| Browser page and generated Svelte client | Existing user session and cookie write guard. Server-rendered data and browser caches stay scoped to the verified caller and workspace. |
| Script or machine calling an API | Server-side client supplies `X-API-Key` over HTTPS from its secret store. The generated client can use the existing HTTP transport’s `headers` option. Audit the key ID and stable service-account identity separately. |
| Hosted Claude or ChatGPT calling MCP | Keep the bearer grant for the canonical resource and user consent. A machine key grants no access to this OAuth-only endpoint. An operator could enable a separately configured machine client where the host supports it. |
| Armorer execution | Translate the verified caller’s effective authority into `ToolRequestContext` before calling the same pinned tool. Credentials stay at the HTTP boundary. |

In this app’s mixed session/key entry, an explicitly presented key is authoritative. Reject an empty, invalid, expired or revoked key even when the request has a valid session cookie. Reject simultaneous explicit `X-API-Key` and `Authorization` credentials. Use the session only when no explicit credential is present. These are proposed route policies: the existing generic Backchannel verifier also recognizes `Authorization: Bearer` as a possible API key. Configure the hosted MCP path independently so a permanent key can never satisfy its OAuth audience or consent check. Velveteen forwards cookies and `Authorization` on eligible same-origin `event.fetch` requests; do not add ambient forwarding for `X-API-Key`. Use the verified local principal for server-side work and a destination-bound client for explicit machine calls. [Velveteen fetch behavior][key-request], [Backchannel client transport][key-client]

Generate a cryptographically random secret. Persist its verifier, public ID, label, subject, workspace, scopes, expiry and revocation state. At issuance restrict grants to permissions the administrator can delegate. At use intersect those grants with the service account’s current authority. Keep that subject stable across rotation. The replacement and retiring key can overlap until the retirement cutoff. Private responses and diagnostics must not persist or expose the secret.

A disposable built Velveteen endpoint accepted a named read-only service through Backchannel’s real verifier and rotating store. The observed outcomes were a 401 for a missing key, a 200 for the service’s read, a 403 on write, success for both keys during overlap, then a 401 only for the revoked key. Acceptance for the durable version adds restart and two-instance revocation, tenant isolation, removed service membership, no cookie fallback after a bad key, and separate OAuth-only MCP admission. Exercise an allowed and denied catalog call as well as a plain Velveteen route; use the same operation policy for sessions, keys and OAuth.

### An API Keys settings page in a fresh app

Ship four Backchannel operations, their pregenerated Svelte bindings and an optional `ApiKeySettings` component. The page uses the same public bindings available to an app building a custom interface. The credentials package generates the bindings from its management catalog during development and verifies them before distributing its public entries. Consumers of the standard management contract have no generation step.

In the starter's `src/server.ts`, mount the management handler beside the app's other services. These package entries, the management handler and the `mounts` option are proposed. `apiKeys` is the service configured above. The app’s account directory supplies the verified session and the service accounts and scopes the operator may select. The mount can coexist with `/api` for equipment and `/settings/api-keys` for the page.

```ts
import { createApiKeyManagementHandler } from '@lostgradient/credentials/api-keys/backchannel';
import { createApplication } from '@lostgradient/velveteen/server';
import { accounts, apiKeys, publicOrigin } from './server/services';

const application = await createApplication({
  publicOrigin,
  generation,
  mounts: {
    '/key-admin': () =>
      createApiKeyManagementHandler({
        apiKeys,
        publicOrigin,
        authenticateSession: accounts.authenticateSession,
        listIssueTargets: accounts.listManageableServiceAccounts,
      }),
  },
});
```

The handler serves JSON-RPC over HTTP at `/key-admin/jsonrpc` with the existing Backchannel operation handler. The same export path exposes the reusable operation collection `apiKeyManagementOperations`. In the web app, `authenticateSession` requires its verified human session. A desktop host with an explicit trusted local operator can supply its guarded operator authenticator at that same boundary, as in the [Interborough integration](backchannel-clients-and-tool-approvals.md#api-keys-in-interborough-settings). The library never infers operator authority from a loopback address. It applies the configured public-origin CSRF check for browser writes and marks responses `Cache-Control: private, no-store`. All four operations have `mcpExposable: false` and independently require an admitted management actor and workspace. Composing them into another catalog must preserve the same admission, CSRF and response policies. A service key or equipment OAuth grant alone cannot administer keys.

The server load for `src/routes/settings/api-keys/+page.server.ts` returns only the opaque cache scope. An authenticated parent layout that already supplies this value can supply it to this page too. The scope changes with the signed-in user, workspace or authority revision. The API determines authority from each verified request.

```ts
import type { PageServerLoad } from './$types';
import { accounts } from '../../../server/services';

export const load = (async ({ request, setHeaders }) => {
  const session = await accounts.requireSession(request);
  setHeaders({ 'cache-control': 'private, no-store' });
  return { catalogScope: session.catalogScope };
}) satisfies PageServerLoad;
```

The complete `src/routes/settings/api-keys/+page.svelte` renders the optional settings UI. It supplies its own heading by default. A host layout that already renders a visible title can pass its ID with `aria-labelledby` and render a single heading. The component owns its generated provider and disposes the previous scope’s list, commands and open secret dialog when the scope changes.

```svelte
<script lang="ts">
  import type { PageProps } from './$types';
  import { ApiKeySettings } from '@lostgradient/credentials/api-keys/ui';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>API keys</title></svelte:head>
<ApiKeySettings baseUrl="/key-admin" scope={data.catalogScope} />
```

The browser-safe `@lostgradient/credentials/api-keys/svelte` entry exports `ApiKeysProvider`, `getApiKeysHost` and the four bindings below. Only the optional UI entry imports Cinder. The default screen uses a metadata table, an issue form for the label, service account, scopes and optional expiry, a copy-once dialog for a newly minted secret, and a revoke confirmation naming the selected key. Rotation identifies the old and replacement keys and shows when the overlap ends.

| Backchannel operation | Generated Svelte binding | Contract |
| --- | --- | --- |
| `apiKeys.list` | `useApiKeysList(host)` | Returns visible key metadata and row actions, plus the targets and delegable scopes for the issue form. Recheck authorization on submission. |
| `apiKeys.issue` | `useApiKeysIssue(host)` | Accepts label, target subject, scopes and optional expiry. Derives the workspace from the session. Returns the new public ID and secret once. |
| `apiKeys.rotate` | `useApiKeysRotate(host)` | Accepts the retiring key’s public ID. Returns the replacement ID, one-time secret and overlap cutoff. |
| `apiKeys.revoke` | `useApiKeysRevoke(host)` | Accepts a public ID and returns its revoked status. A subsequent authenticated request using that key fails. |

The catalog marks the issue and rotate results for one-time delivery. The Svelte generator uses that declaration for both headless bindings. For example, `await issue.mutateAsync({ subject, label, scopes })` delivers `{ id, secret }` to the submitting component. The binding retains pending status and safe faults. It keeps the successful payload out of query and mutation history, hydration, persistent storage and instrumentation. The dialog drops the secret on dismissal or teardown and ignores a late response after a scope change. Run commands only on a user action. Each successful command invalidates the active scope’s list. If the server may have committed but the response was lost, report the uncertain outcome and refetch metadata so the operator can reconcile it. Reconnect and reload never replay those commands.

In the fresh-app acceptance test, install the packaged entries, link to the page, issue a read-only key, use it for a real equipment read, reload the page, rotate the key, then revoke the replacement and verify it stops authenticating. Check the chosen overlap boundary independently. After dismissal and reload, search the document, navigation data, both client caches and captured server diagnostics for the exact returned secret. A second workspace cannot list the first workspace’s key or rotate or revoke it by guessed ID. Check CSRF refusal, denied grants, and the absence of all four operations from MCP discovery and dispatch. Verify that the browser bundle contains no storage driver, credential verifier or server configuration.

## Generating clients and serving them

Generate from the same catalog descriptors the server registers. Code generation inspects contracts without constructing a production runtime, opening a database or requiring payment, identity or other service credentials. An integration can defer runtime services until invocation. CI compares the generated snapshot with the composed runtime catalog and verifies that regeneration is deterministic.

Declare read keys, pagination fields, invalidation targets, replay guarantees, and event cursors only on operations that supply them. Generate plain callables for the rest. Verify paged reads on `equipment.list` with a cursor and composite item keys. Verify that a reactive filter change drops a superseded response, that SSR hydration avoids a duplicate request, that an attachment releases its observer, and that an offline reconnect never repeats `equipment.rename`. Domain terminology, inferred conflict messages, payment idempotency and application buttons belong to consumers.

`createApplication({ mounts })` accepts a server-only map of prefixes to factories returning Fetch handlers or objects with `fetch` and optional `close`. Validate collisions, remove the mount prefix once, preserve public discovery URLs, honor aborts, enforce the same request policy for internal fetches and external requests, and return the mounted handler’s own 404. Own service lifetime across page-only rebuilds and release each service once. Use filesystem routing for pages. The native Armorer host owns request-scoped bearer validation and grant-to-tool authority mapping; Velveteen can mount that service as a Fetch handler.

## Delivery and acceptance

The public package contract is complete when a fresh consumer passes the following checks in development and from a production build. Use exported entry points installed from local archives outside the monorepo. Inspect browser build inputs and dependency manifests as well as executing the scenarios. The application, client generator and MCP checks use no Bureau, Interborough or demo-plugin dependencies.

| Configuration | Binary acceptance |
| --- | --- |
| Velveteen alone | The equipment page serves and navigates with no API or toolbox installed. |
| Backchannel alone, then mounted in Velveteen | A plain TypeScript client reads the list and renames an item. The clean web app reads the same data through SSR and its generated Svelte bindings. A denied write leaves the record unchanged. |
| Backchannel plus MCP, headless | A real SDK client lists the selected ordinary operation, invokes it and receives a schema-valid result. An excluded operation is unavailable and a denied caller cannot run it. An Armorer client imports the unary lookup with the correct read-only hint. |
| Armorer alone, then mounted in Velveteen | A real client discovers a selected native tool, calls it and reads a registered resource on the same endpoint. The app serves its pages beside it. Each incoming caller retains its own verified identity. |
| Projected toolbox with all three libraries | One asset lookup produces the same authorized result through a generated fetch client, the Svelte page and MCP. Instrument the tool to prove one invocation per successful request and zero for denied requests. Adding one more exposed tool changes the selection and generated output, with no transport, router or MCP handler edits. |

Build the Velveteen mount, portable client output and generic MCP conformance independently. The Svelte target consumes the portable output and behavior descriptors. The toolbox projection connects to the existing dispatch paths. Join those changes in the equipment app and run the installation, build and real-client checks. The existing package-level commands are `bun run typecheck` and `bun run test` in `packages/backchannel`, `packages/backchannel-mcp` and `packages/armorer`. Velveteen supplies `bun run test`, `bun run test:slow` and `bun run test:package-consumer` in `packages/velveteen`. Extend the clean-consumer suite with the matrix above. These gates close the reusable library work independently of an Interborough release.

### Mount conformance

The proposed `mounts` option has this structural type. A factory creates the endpoint once. Its `fetch` function handles individual requests and may use its library’s own request authenticator.

```ts
type FetchHandler = (request: Request) => Response | Promise<Response>;
type Service = FetchHandler | { fetch: FetchHandler; close?: () => void | Promise<void> };
type Mounts = Readonly<Record<string, () => Service | Promise<Service>>>;
```

| Boundary | Contract |
| --- | --- |
| Registration and dispatch | Velveteen accepts a server-only map of mount paths to factories. A factory returns a standard Fetch handler or an object with `fetch` and optional `close`, synchronously or asynchronously. Capabilities belong to the provider. Backchannel and Armorer keep their current constructors. Server-only imports stay out of browser bundles. One declaration supplies the mount to network requests and same-origin `event.fetch`. A project adds no catch-all route file or transport middleware to make either work. |
| URLs and authority | Compose the mount under the application base path. Match complete path segments and remove the mount prefix once. Preserve the method, query, encoded identifiers, headers, body stream, response status and cancellation signal. Preserve public endpoint addresses where protocol discovery needs them. Declared mounts own their response, including a 404. Validate collisions with other mounts, protected framework paths, assets and competing explicit page or endpoint paths before serving. An app-wide not-found view handles only the remaining document space. |
| Request policy | The same host admission, request identity and response-release policy cover external requests, internal loads and streaming bodies. Backchannel enforces operation authorization. Native Armorer receives the verified caller through its supported transport/tool context when a tool needs identity. A host adapter must convey that trusted context or refuse the protected call. Recheck authority for resumed or task-backed work. Test refusal before the callback, isolation between concurrent callers and revocation before releasing private output. |
| Lifetime | Validate declarations before starting factories. Start each service once per owning host lifetime, close already-started services if a later factory fails, and call each owned `close()` once at shutdown. Preserve mounted service identity through a page-only rebuild so an in-flight Armorer input round, or the single owner of a task store, survives swapping page generations. Exercise aborted streams, failed rebuild and shutdown. `Bun.serve` and WebSocket upgrades stay with the listener. |
| Dependencies | Velveteen owns generic Fetch mounting. Its core does not import Backchannel, Armorer, Bureau or an MCP SDK. Backchannel owns catalogs and the portable client. Its Svelte runtime is opt-in. Armorer owns toolboxes, execution and native MCP. The server-only toolbox projection imports Backchannel and Armorer. The application owns service assembly and admission policy. Browser build metadata and an independent consumer enforce these edges. |

Keep Velveteen’s `/_remote` protocol available for application-owned interactions. The generated catalog client and bindings already carry Backchannel’s validation, faults, pagination and cache keys. Implementing a second remote endpoint for every operation would require two declarations to serve one API. A host that also supports WebSocket upgrades keeps the listener and delegates ordinary Fetch requests to the same handler used by page loads. See the [server hooks][velveteen-hooks], [Backchannel handler][velveteen-handler] and [remote protocol][velveteen-remotes].

### Router recommendation

Adopt explicit service composition and keep Velveteen’s filesystem router for Svelte pages. RedwoodSDK demonstrates the value of seeing handlers, route groups and request policies together in code. That is the right experience for installing an API or a toolbox under a prefix. Page modules in Velveteen already produce one manifest for server dispatch, the browser route graph and generated route types. Static discovery gives the builder the page, layout, error, load and endpoint modules it needs to keep server code out of browser chunks. An ordered route table would have to supply all those facts as well. [RedwoodSDK routing][redwood-routing], [Velveteen route discovery][velveteen-discovery] and [manifest types][velveteen-manifest].

I tested the choice at Corvidae `e1e8568e`. A disposable fixture translated all 53 production route patterns into filesystem routes and supplied a representative URL for each. The real server and browser matchers picked the expected route in every case, including `/chats/new`, the nested workflow run and a plugin path with multiple segments. One static `/plugins/[plugin]/[...path]` page can consult the live plugin registry. Enabling a plugin need not rebuild the document graph. These checks establish matching. The actual components, URL escape/restore behavior, client transitions and installed assets still require the [Interborough adoption gate](backchannel-clients-and-tool-approvals.md#full-velveteen-adoption-in-interborough).

A fully code-authored page tree would earn its place if a real Interborough route family cannot express its layout, typed links or runtime behavior cleanly through registered pages and service mounts. Use that family as a regression fixture. Reconsider the authoring layer against the same manifest and build, without adding a second runtime matcher. For now the demonstrated gap is installing a Fetch service beside those pages.

### Independent consumer and evidence

Use the equipment catalog as the clean consumer. Install local package archives in a directory outside the workspace. Run the installation matrix through public exports in development and production, then add an operation and regenerate. The consumer’s transport, router and MCP registration must remain identical. Inspect the browser bundle to catch server imports.

A runtime probe at Corvidae `e1e8568e` used actual `createApplication`, `createOperationHandler` and `createMCP` with a small in-memory registry and a request hook implementing the proposed dispatch. A nested fetch called Backchannel. The official MCP client discovered and invoked an Armorer tool through the same Velveteen dispatcher in both supported protocol eras. Earlier probes confirmed isolation for two callers, HTTP 401 for an unauthenticated Backchannel request and cancellation before dispatch. The public `mounts` option, managed lifecycle, protected native tool identity, clean-consumer application and installed Interborough gate are proposed implementation work. [Armorer MCP tests][armorer-conformance] and [Velveteen clean-consumer test][velveteen-clean-consumer].

At checkout `84f50eabb7`, 27 catalog MCP tests and 20 native Armorer MCP conformance tests passed. A separate disposable round-trip test connected the official SDK client directly to a Backchannel Fetch handler, imported its tools with Armorer’s `fromMcpClientTools`, and executed `probe.echo`. In both protocol eras the imported tool returned the structured input object and the unexposed tool was absent. This verifies an existing headless integration. Selected-tool projection in the opposite direction and the clean installed app are new acceptance gates.

### Dependencies between deliverables

These package boundaries are independently verifiable. The neutral MCP adapter can pass conformance before a toolbox is projected. The final clean-consumer test exercises their composition.

| Deliverable | Depends on | Completion evidence |
| --- | --- | --- |
| Behavior contract | — | Round-trip the neutral metadata and MCP eligibility through the snapshot. Generate from two differently shaped ordinary catalogs. Invalid fields, conflicting behavior and unavailable operation references fail deterministically. |
| Portable typed client | — | A browser consumer calls the current catalog over an injected transport, preserves cancellation and fault advice, and bundles without application or server imports. Regeneration is deterministic. |
| Toolbox projection | Behavior contract | A selected pinned tool becomes a Backchannel operation with preserved validation, output and authority. Missing versions, name clashes, unsupported shapes, transforms with conflicting semantics and undeclared pauses fail explicitly. A denied call never invokes the callback. |
| Generated Svelte bindings | Behavior contract, Portable typed client | The generator emits scoped paged reads and explicit commands. Tests cover stale responses, abort, scope switches, validated seeds, initial versus refresh errors, bounded duplicate-free paging, attachment teardown, and zero writes on mount/reconnect. |
| MCP behavior and conformance | Behavior contract | A standalone catalog serves a unary read that an Armorer client imports and invokes. MCP listings, result schemas and effect hints for reads and writes agree with dispatch. Both protocol eras pass. Port the metadata, bounded-output and disclosure assertions here. |
| Velveteen service mounts | — | A clean Velveteen starter accepts Fetch services by prefix with no provider dependency. Assert collision rejection, matching internal and external dispatch, private response release, streaming cancellation, failed-start cleanup and exactly-once shutdown across a page rebuild. |
| Reusable API-key library and host integration | — | A fresh app supplies storage and account policy, issues a key, lists its metadata, rotates with overlap and revokes by public ID without implementing a key store. Verify persistence after restart and revocation across two instances sharing a database. A plain Velveteen endpoint and a Backchannel operation enforce the same current workspace and grants. An invalid explicit key never falls through to an authenticated session. The OAuth-only MCP endpoint refuses that key. |
| Packaged API Keys settings page | Reusable API-key library and host integration, Generated Svelte bindings, Velveteen service mounts | A fresh app mounts the shipped operations and renders the shipped component through public exports. Exercise all four actions and a real equipment call. A custom screen can import the same four bindings without the default UI. Verify scope isolation, one-time disclosure, failure after revocation, and the absence of key-management tools from MCP. |
| Shared protected remote MCP HTTP host | — | A standalone Fetch service on a real listener serves canonical resource discovery and validates a token for a configured issuer. Reject invalid audience and expired grants. Return a usable scope challenge. The installed dependency graph includes neither Backchannel nor Velveteen. |
| Built-in connector sign-in | Shared protected remote MCP HTTP host | Use a Protokit-backed issuer, durable store and default consent response with the app’s existing login. The SDK completes sign-in across restart. Grants enforce subject, client, tenant, audience and revocation. |
| Shared browser sign-in | — | With a test OIDC issuer, a clean app opens a protected page, signs in, returns to that page and signs out. Restart between login start and callback. Complete the callback on another instance, reject replay, revoke a session across both instances, and exercise concurrent tabs and equal emails belonging to distinct subjects. Run against both a Fetch host and a mounted Velveteen app. |
| Browser sign-in and connector consent together | Shared browser sign-in, Built-in connector sign-in | Start from MCP discovery in a signed-out browser. Complete login, consent to read and call lookup. A subsequent connection in the signed-in browser goes directly to consent. Refuse an unapproved write, deny consent after switching users or workspaces, and reject cookie-only MCP access. Browser sign-out ends a pending consent. Disconnecting one grant ends its calls and refresh while a second grant stays usable. Loss of membership denies both the browser and MCP. |
| Packaged Connected apps inventory and settings UI | Built-in connector sign-in, Generated Svelte bindings, Velveteen service mounts | A fresh app mounts the shipped operations and loads the packaged page. Create two grants to the same client and a third to a different client. Revoke one through the page during refresh. On a second host verify its next tool call, refresh and further private stream delivery fail while the other grants and session still work. Separately revoke a newly approved grant before its first code exchange and verify the exchange fails. Verify another workspace and user cannot list or revoke it, a token cannot call the management operations, and fresh consent yields a new ID. |
| Protected native Armorer HTTP | Shared protected remote MCP HTTP host | A Bun app serves its selected, pinned toolbox without Backchannel or Velveteen. Prove trusted identity, scope refusal, grant-bound continuations and teardown. Use the built-in issuer to exercise live sign-in and a tool call from each hosted client before claiming compatibility. |
| Velveteen host and load integration | Portable typed client, Generated Svelte bindings, Velveteen service mounts | An independent app mounts Backchannel with one declaration, serves its pages, and uses an exported generated fetch client and Svelte binding. Exercise protected SSR, hydration, aborts, prefix and base path, no duplicate read, and zero transport rewrites when adding an operation. |
| Independent application with both services | Protected native Armorer HTTP, Built-in connector sign-in, Velveteen host and load integration, Toolbox projection, MCP behavior and conformance | Exercise the installation matrix above, including the catalog mount with the shared protected host, through public package exports. Verify direct native MCP, selected tool discovery, actual hosted sign-in for the advertised deployments, a projected operation, refusal before execution, both protocol eras and clean browser inputs. Adding a tool or operation changes no application wiring. |

## Prior art

Borrow abortable fetch, typed envelopes, request correlation and ambiguous-command handling from `temporal-web`. Borrow runes-based resource observation, context, cancellation, pagination and Svelte attachments from `temporal-svelte`. Generate operation wiring from Backchannel’s catalog and reuse TanStack Query’s cache. Temporal-specific resources and its application client stay in Temporal Toolkit.

From Protokit, port the protocol metadata assertions, real-client and Inspector checks, input/output validation, response-size and disclosure tests, and tool-selection fixtures. Run them against a generic catalog and a native toolbox. Port protected-resource discovery and the remote connector smoke into the optional protected-host profile. A deployment can select an existing issuer or separately adopt Protokit’s authorization-server implementation. The existing [Protokit metadata tests][proto-tests] and [output bounds][proto-bounds] are the starting points.

Protokit source examined at [`012ff2d5`][protokit], with [metadata tests][proto-tests], [response bounds][proto-bounds] and [golden prompts][proto-prompts]. The published `@lostgradient/mcp` was `0.2.6` when checked. The local `../temporal-toolkit` source examined was `8418129f`. The relevant files are `packages/temporal-web/src/{operation,protocol,http}.ts` and `packages/temporal-svelte/src/{context,attachments,read-resource.svelte,commands.svelte}.ts` plus `src/kit/`. Its Svelte peer is `~5.58.0`. Corvidae’s inspected lock resolves `5.57.0`. Port and compile against Corvidae’s toolchain.

## Interborough adoption

Interborough will use Velveteen for its document routes, generate clients for eligible catalog operations and use the native host transports it still needs. Its Reviews page and panel share one decision binding. Bureau owns durable orchestration; the application owns human authority, the payment ledger and settlement. Those are downstream requirements for that product. The [Interborough case study](backchannel-clients-and-tool-approvals.md) contains its full adoption scope, cleanup, tests and the two-reviewer race. Its separate completion gate exercises the installed application.

[claude-hosted]: https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
[chatgpt-hosted]: https://developers.openai.com/plugins/build/auth
[proto-oauth]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/oauth/index.ts
[proto-web-session]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/applications/web/src/lib/session-authentication.ts
[proto-login]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/applications/web/src/routes/google-authentication-routes.ts
[proto-bridge]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/applications/web/src/lib/oauth-authorize-seams.ts
[proto-connections]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/applications/web/src/lib/consent-inventory.ts
[proto-grant-channel]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/http/grant-revocation-channel.ts
[proto-cimd]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/oauth/client-metadata-documents.ts
[proto-http]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/http/serving-layer.ts
[proto-stores]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/oauth/stores.ts
[proto-pg]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/oauth/postgres/index.ts
[proto-consent]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/applications/web/src/views/oauth-authorize-page.svelte
[proto-scope-default]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/oauth/scope-utilities.ts
[proto-sveltekit]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/sveltekit-mount.ts
[tool-sources]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/armorer/src/integrations/tool-sources/index.ts
[key-verifier]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/backchannel/src/authentication/credential-verifiers.ts
[key-principal]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/backchannel/src/authentication/api-key.ts
[key-store]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/backchannel/src/authentication/rotating-api-key-store.ts
[key-hooks]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/velveteen/src/server/types.ts
[key-request]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/velveteen/src/server/request.ts
[key-client]: https://github.com/stevekinney/corvidae/blob/6268efe8eb6849f76ea1b91b9e6e568e29b15f5f/packages/backchannel/src/client/json-rpc-http-transport.ts
[proto-connectors]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/CONNECTORS.md
[mcp-auth-spec]: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
[protokit]: https://github.com/stevekinney/protokit/tree/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9
[proto-tests]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/metadata-contract.test.ts
[proto-bounds]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/tool-response.ts
[proto-prompts]: https://github.com/stevekinney/protokit/blob/012ff2d58fadc7a24d0951a2ba425c37aa8d03a9/packages/mcp/src/golden-prompts.ts
[velveteen-hooks]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/src/server/types.ts
[velveteen-handler]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/backchannel/src/handler/operation-handler.ts
[velveteen-remotes]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/src/remote/protocol.ts
[redwood-routing]: https://docs.rwsdk.com/core/routing/
[velveteen-discovery]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/src/routing/index.ts
[velveteen-manifest]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/src/routing/manifest-types.ts
[armorer-conformance]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/armorer/test/mcp-conformance.test.ts
[velveteen-clean-consumer]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/tests/build/clean-consumer.test.ts
[handler]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/backchannel/src/handler/operation-handler.ts
[catalog-mcp]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/backchannel-mcp/src/operation-tools.ts
[generator-public]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/backchannel/src/generator.ts
[native-mcp]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/armorer/src/integrations/mcp/index.ts
[native-server]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/armorer/src/integrations/mcp/server.ts
[native-tools]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/armorer/src/integrations/mcp/tools.ts
[native-tasks]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/armorer/src/integrations/mcp/tasks.ts
