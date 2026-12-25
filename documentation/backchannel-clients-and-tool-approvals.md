# Interborough adoption and the tool approval case study

The [package integration spec](backchannel-armorer-and-velveteen.md) owns the reusable APIs and their independent acceptance app. This companion covers Interborough’s full Velveteen adoption and one demanding application workflow. Bureau coordinates a signed tool approval, and the demo plugin owns the durable refund intent and payment behavior.

## What exists

Sources below refer to Corvidae `e1e8568e`. Code examples marked _proposed_ describe the design. Existing tests cited here explain the starting behavior.

- Backchannel already owns `defineOperation`, runtime input/output validation, operation catalogs, snapshots, fault envelopes, transports, and TypeScript client generation. `createCatalogClient` takes a `CatalogTransport`. The Bureau generator already emits typed methods into Interborough and binds them to its JSON-RPC transport. The remaining work is a portable output and Svelte generation. [Client seam][client] and [Bureau generator][generator].
- The generic server adapter already lives in `@lostgradient/backchannel-mcp`. Interborough supplies the inspectors plugin’s built panel, allowed tools and host callbacks. Bureau passes resources and tool metadata into the mount. Backchannel serves the resource and dispatches its tool calls. Weft owns its engine-specific tools and stdio server. The generic mount calls Backchannel dispatch as the authenticated principal and serves subscriptions as bounded, cursor-based polls. [Generic mount][mcp-mount].
- Armorer already serves toolboxes with `createMCP` and imports remote tools with `fromMcpTools` or `fromMcpClientTools`. Its toolbox owns policy, signed approvals, grants, tool execution, and rich results. Bureau already persists pending approvals from run steps and claims their resolution across processes. [Armorer MCP exports][armorer-mcp], [approval persistence][persist], and [decision claims][claims].
- The demo tool takes `{ orderId, cents }` and currently returns `{ orderId, refundedCents: cents }`. The page test exercises a real host and the panel test exercises a real sandbox with fixture tool results. Neither demonstrates settlement with a payment provider. [Refund tool][demo], [page test][page-test], and [panel test][panel-test].

## Ownership and dependencies

| Owner | Responsibilities in this design |
| --- | --- |
| Armorer | Own the versioned tool, input validation and effects metadata, execution policy, signed argument binding, admission and resume. Expose enough schema information for an integration to project a tool. Preserve native MCP facilities for media, progress, elicitation, prompts, resources, and MCP Tasks where used. |
| Backchannel | Own transport-neutral behavior metadata, its snapshot, the typed client and generation target, and normalized transport outcomes. The optional Svelte runtime owns resource mechanics. The optional MCP server package owns mapping operations to MCP. A server-only toolbox integration depends inward on Armorer and Backchannel. |
| Bureau | Authenticate the requester and reviewer, enforce ownership, bind the refund request to one task, persist and recover the pending approval, arbitrate decisions, and write audit and session outcomes. Own the Reviews contract and its browser-safe generated artifacts. |
| Refund tool and host | The demo plugin owns order rules, immutable refund intents, the conditional payment ledger, and the provider interface. The first implementation supplies a durable fake provider. The tool submits the money movement. Bureau hosts the integration and supplies trusted storage and caller context. Generic libraries do not acquire a payment dependency. |
| Interborough and the inspectors plugin | Compose the browser client with host-specific transports. Own query-cache scope, live refresh policy, panel permissions and lifecycle, Cinder components, accessibility, copy, drafts, focus, and selection. |
| Velveteen | Own page discovery, server and browser compilation, document routing and navigation, request events, and the lifecycle of mounted Fetch services. Interborough owns its application assembly and delivery. |

Proposed distribution is a browser-safe, server-load-compatible `@lostgradient/bureau-client` with a `/reviews/svelte` entry shared by page and panel. The generic Svelte runtime is an optional sibling of Backchannel. Place the tool projection in a server-only integration workspace. Neither core package needs to import the other, and importing a plain client must bundle neither Svelte nor the MCP server SDK. Permit the browser client explicitly in the [plugin dependency rules][dependency-rules]. Keep the existing Bureau generator as the build-time consumer of the live catalog. Generate into the new package and update the consumers directly.

## Full Velveteen adoption in Interborough

Deliver the generated client and Reviews bindings in the current shell while the Velveteen host work proceeds. Move Reviews through the full document lifecycle first. Interborough is the production consumer. The migration includes its whole route graph, host boundary, developer workflow, and installed build.

| Delivery boundary | Refactor and proof |
| --- | --- |
| Scope the application client | Instantiate the portable client and bindings at the existing `WorkspaceLifetime` and `QueryClientProvider` boundary. Replace module-level `bureauClient` access in migrated consumers with this scoped client. Keep the browser’s pre-dispatch write guard, typed dry-run results, structured fault advice, and abort signals. Unary calls still use the composed `/jsonrpc`, subscriptions use `/bureau/v1/subscriptions`, and the panel uses its manifest-limited bridge. An actor change aborts reads, clears old rows and prevents late receipts from entering the new view. |
| Cover each API consumer | Inventory route and library call sites against the served catalogs. After Reviews, cover read-heavy domains such as audit, checks and schedules, then tasks and goals with related invalidations, then Chat and live feeds. Use the generated typed client for each declared call and its Svelte binding when it has declared behavior. Preserve domain projections, subscription cursors/reconnect, human waits, and upload chunking. For host administration, AG-UI streaming, direct asset bytes, OAuth callbacks and sandbox messages, record the actual protocol and owner. Completion means every production call site has a matching contract or a named protocol reason. Test the inventory against imports and transport entry points as new uses land. |
| Render Reviews in the real host | Build a Velveteen page with a request-local first-page read, private cache policy, existing Cinder shell and generated Svelte binding. Verify two users get different authorized HTML and navigation data, hydrate with no duplicate read, check denial and revocation before releasing private output, and click the real Approve button. The independent panel still uses the same operation and observed round. Distinguish missing assets or API endpoints from an application not-found document. |
| Replace the document router | Build the candidate Velveteen filesystem route graph from actual `+page`, `+layout` and server modules wrapping the existing page components. Transfer URL matching and navigation to one manifest, retaining app-owned breadcrumbs, layout metadata and lazy components. Test static and parameterized routes, reserved and encoded IDs, wildcard plugin pages, redirects, query state, back/forward, unsaved-change guards, focus, retained detail views and chunk recovery. Keep one router in each running document. Develop and test the candidate separately from the existing shell, then switch the document handler and remove the old History API router, shell fallback and mount-only entry when parity passes. Panel HTML remains a separate artifact. |
| Verify the application people install | Embed the Velveteen application in Interborough’s existing Bun listener. Preserve the supervisor, child-process development build, atomic publication, previous good generation on failed rebuild, live responses during retirement, custom Shiki/WASM/CSS handling, and plugin panel artifacts. Exercise direct links, an authenticated read and an approval from the installed binary with the source tree absent. Test routing precedence for APIs, assets, document navigation and WebSocket upgrades on the same guarded listener, including refused requests and asset 404s. Exercise discovery and MCP through their registered paths. |

Freeze the current document route inventory as a parity fixture before removing the old registry. It contains 53 patterns at the inspected revision. Refresh the inventory from the live registry at execution time, then map every pattern to its Velveteen module and a named browser assertion. Cover deep links and client navigation, static `new` versus an identifier named `new`, query-carried `.` and `..`, wildcards, retained views, leave guards, redirects, focus, chunk recovery and the 404 document. Preserve the separate host method/path policy inventory for APIs, assets, sockets, delegated operations, OAuth callbacks and triggers. Assert that one class cannot fall through into the document handler or acquire another class’s authority. Closing the cutover requires deleting the old production router, mount-only browser entry and shell fallback once the installed candidate passes. [Identifier handling][identifiers] and [host policy inventory][host-route-policy].

The compiled production graph is part of the cutover. Velveteen’s present `buildProduction` options do not expose Interborough’s custom Bun plugins. Prove the existing behavior on a real build. If the graph cannot express a required asset transform, expose the smallest build option that lets the app supply it and validate it with the same fixture. [Production builder][velveteen-build], [Interborough transport][velveteen-bureau-transport], [application lifetime][velveteen-lifetime], [composed endpoint][velveteen-composed], [host authority][velveteen-authority], and [installed-release harness][velveteen-release].

## API keys in Interborough Settings

Add **API keys** at `/settings/api-keys`, between MCP and Plugins. The description is “Manage keys that let other programs call this workspace.” Models and Plugins continue to own the credentials Interborough presents to other services. API reference describes the operations and scopes. A link from there to API keys gives someone reading the API documentation a direct route to issuing a credential.

At Corvidae `b9ab522e5e`, the [Settings section registry](../applications/interborough/src/routes/settings/settings-sections.ts) supplies both the desktop navigation and the mobile section picker. The [document route table](../applications/interborough/src/app/routes.ts) still lazy-loads the current pages. Target the Velveteen cutover for this addition. Keep the existing Settings navigation, breadcrumb, responsive heading and content layout. The [current frame](../applications/interborough/src/routes/settings/settings-frame.svelte) also loads deployment settings and subscribes to restart events. Move that data dependency into the sections that use it. Key management gets its loading, failure and refresh states from its own catalog. If shipped on the earlier router, the same URL needs a lazy route entry and a [view probe](../applications/interborough/src/app/view-probes.ts) exemption from the generic settings read.

### Use the host’s identity and permissions

Reuse `createHostAuthority`, Bureau’s `withWorkspaceMembership` and the `administrator-shared` class. The host already resolves the workspace bound to its storage, pins the request’s actor and owner, and rechecks membership before releasing a private response. Require current `workspace:use` and `workspace:manage` and an admitted operator for all four operations. Recheck before a credential change and before sending a one-time secret. Read the target key in the same workspace and restrict requested grants to what the operator can delegate to the chosen service. The browser sends form values and public key IDs. It cannot select the administrator or workspace. [Host authority](../applications/interborough/src/host/host-authority.ts), [Bureau membership](../packages/bureau/src/http/workspace-principal.ts) and [resource classes](../packages/bureau/src/http/workspace-authorization.ts)

The installed desktop host has a trusted loopback owner, `local-owner`, and optionally the A2A service. For the desktop profile, explicitly admit the existing local operator after the host and origin guards, with no presented machine credential. Use the canonical management origin and the packaged handler’s browser write guard. This is local operator authority, with the same trust in local processes as the rest of the desktop host. For a shared-workspace browser, admit a verified human session mapped to a current user membership with `workspace:manage`. That requires new session authentication and a membership admission path for that credential. The current directory accepts local and API-key identities. An API key mapped to a user, a service credential, a model-provider key, and the engine relay’s internal key do not satisfy interactive management admission. Refuse management in shared mode until an interactive identity is available. Keep the settings page and its handler off the A2A public-origin allowlist. [Local membership](../applications/interborough/src/host/workspace-principal.ts) and [listener guard](../applications/interborough/src/host/request-guard.ts)

The browser already resolves `/api/v1/principal` and clears the query client on a workspace lifetime change. The client currently keeps only the workspace and actor IDs from workspace membership and filters scopes to Weft’s vocabulary. Have the Velveteen server load project a management decision and an opaque scope derived from the host workspace, actor and membership revision. A denied load returns only a safe explanation. The page can display that explanation in the Settings shell without requesting key metadata. `/host/session` is a deployment-operator introspection endpoint and returns a subject and a list of Interborough API scopes. It does not establish a human session. [Browser principal](../applications/interborough/src/lib/scopes.svelte.ts), [workspace lifetime](../applications/interborough/src/app/app.svelte) and [host session contract](../applications/interborough/src/lib/host-session.ts)

### Shared browser sign-in in Interborough

For shared browser sign-in, adopt the [shared browser sign-in service](backchannel-armorer-and-velveteen.md#shared-browser-sign-in) on an explicitly configured HTTPS web origin. Interborough supplies the OIDC provider registration and maps a verified issuer and subject to a stable user in the workspace bound to Bungalow storage. Ship a trusted membership lookup for this deployment, or accept one from the embedding host. A valid upstream login without a local membership has no workspace access. Supply the same live membership policy to the MCP issuer when evaluating a user's delegable permissions.

Admit a distinct `browser-session` credential in Backchannel’s principal contract and Bureau’s workspace resolver. It can resolve only a current `user` in the bound workspace. Update introspection and the browser’s response parser together. Compose the session authenticator before Bureau’s header-only local fallback and evaluate authentication by surface. The shared web origin never mints a local owner from a missing, expired or invalid credential. The desktop-only trust path stays on its guarded listener, and the A2A origin keeps its existing protocol allowlist. Host deployment operations retain their existing local authority requirement. Register public sign-in and callback routes, CSRF-protected sign-out, and only the intended shared web and OAuth endpoints under the host’s route policy.

Use the host’s request-local identity and membership revision for private SSR, internal fetches and cache teardown. Preserve the existing revalidation before sensitive writes and private response release. A cookie-authenticated subscription or socket upgrade must check the browser origin, pin the same identity, and stop releasing private data after logout or loss of membership. The generated settings client can use the same-origin cookie. A signed-in member can consent to their own grantable MCP reads. API-key administration still requires `workspace:manage`. A connector token, including one delegated by an administrator, cannot enter the interactive key-management route.

At acceptance, open `/settings/api-keys` on the configured web origin, complete the actual browser login, and return to the page as the mapped administrator. A second member gets the restricted view. Link two MCP clients, grant one only read access, sign out of Interborough, sign back in, and disconnect only that client. Verify that the disconnected client's access and refresh fail, the other client still has only its approved grants, and removing membership denies all workspace access on the next check. A credentialless request to the shared origin never receives local-operator authority.

### Wire the host and the Settings page

The following is proposed app code at the host composition point. `storage` and `authority` already exist there. `interboroughKeyAccess` is the new app policy described above. Its first target can be the existing A2A service. The library owns the credential records, one-time secrets, four Backchannel operations and generated bindings.

```ts
const access = interboroughKeyAccess({ authority, workspace });
const apiKeys = createApiKeys({
  storage,
  resolveAuthority: access.serviceAuthority,
  authorizeManagement: access.authorizeManagement,
});

const mounts = {
  '/host/api-keys': () =>
    createApiKeyManagementHandler({
      apiKeys,
      publicOrigin: managementOrigin,
      authenticateSession: access.authenticateOperator,
      listIssueTargets: access.listIssueTargets,
    }),
};
```

Register `POST /host/api-keys/jsonrpc` in the guarded [host route inventory](../applications/interborough/src/host/host-route-policy.ts) as `administrator-shared`, for both external dispatch and internal Velveteen fetch. `managementOrigin` is the listener’s approved browser origin. The separately configured public A2A origin grants no management access. Use the business API’s credential resolver on incoming machine calls so issuing a key affects an actual service. Put the library's verifier namespace behind host storage protections. Logging uses key ID and operator identity, never the response body.

In the Velveteen `settings/+layout.svelte`, retain the Settings navigation and one page heading. In `settings/api-keys/+page.server.ts`, resolve the management decision through the host, send private, no-store headers, and expose only `keyAccess`. The page body uses the proposed packaged UI with the surrounding layout’s visible title as its accessible name.

```svelte
<script lang="ts">
  import type { PageProps } from './$types';
  import { ApiKeySettings } from '@lostgradient/credentials/api-keys/ui';
  let { data }: PageProps = $props();
</script>

{#if data.keyAccess.allowed}
  <ApiKeySettings
    baseUrl="/host/api-keys"
    scope={data.keyAccess.scope}
    aria-labelledby="settings-heading"
  />
{:else}
  <p>{data.keyAccess.reason}</p>
{/if}
```

The Settings layout gives its visible title the ID `settings-heading`. Cinder's existing `PageHeader` allows a title snippet, so the layout can put the ID on the title text. Add the section label, route and API reference link in Interborough. Use the library’s issue form, metadata list, rotation result and revoke confirmation. On identity or permission changes, retire the old provider and dismiss any secret before rendering the new scope.

A2A gives this slice a real consumer. The current [A2A verifier](../applications/interborough/src/host/a2a-authentication.ts) reads one deployment secret at startup and maps it to subject `a2a`, owner `api-key:a2a`, with `bureau.assets:read` and `bureau.assets:write`. For managed A2A, replace that fixed-secret check with live verification against the library. Preserve the stable service owner through rotation. Multiple keys issued for this target intentionally act as the same service. The local directory can enumerate that one target directly. Additional independent service identities require a trusted target directory and explicit delegable grants. The A2A settings still determine protocol exposure. Provision the first managed key locally before enabling public A2A. After revoking the last key, protected public calls must stay closed through restart. Do not offer a key for the legacy `/api/runs` route on the strength of its documented scope: the route also requires deployment-operator admission.

Verify the installed app deep-links to the page and opens it from both desktop and mobile Settings. Issue an A2A key, use it to fetch an existing asset owned by `api-key:a2a`, rotate it, then revoke the replacement and confirm its next protected read fails. The same key must be refused for another owner's asset and for all four management operations. Test denial for a non-admin, same-origin write enforcement, membership loss before mutation or disclosure, cross-workspace IDs, and the absence of the secret from history, cache, diagnostics and later page loads. Run `bun run typecheck`, `bun run test`, `bun run build` and `bun run test:browser` from `applications/interborough` and include the deep link and lifecycle in the installed-release check below.

## Connected apps in Interborough Settings

Place `/settings/connected-apps` after API keys and before Plugins in the [Settings section list](../applications/interborough/src/routes/settings/settings-sections.ts). Add a link from the [MCP setup page](../applications/interborough/src/routes/settings/mcp/index.svelte). Use the existing desktop navigation, mobile section picker and responsive heading. Title the page “Connected apps” and describe it as “Apps you’ve authorized to act on your behalf in this workspace.” Settings → MCP still provides the endpoint and setup instructions. API keys manages issued service credentials. An external tool source that Interborough signs into belongs to Capabilities.

Render one row per grant with the registered client’s name, its currently usable permissions and the approval date. In the detail, show the workspace, MCP resource and each human-readable permission from consent. Mark a previously approved permission unavailable when the person’s authority no longer permits it. Show the registered identifier and grant reference in details when two rows would otherwise be ambiguous. Use a sanitized display name and never imply a verified publisher based on display text alone.

For example, Studio might show a Claude grant for viewing tasks and schedules and a ChatGPT grant for viewing tasks. ChatGPT could also have an earlier approval for cancelling tasks that is currently unavailable. The server computes these labels for that grant under the effective MCP policy. Resource ownership is still checked by each tool. In the confirmation, identify the selected connection and explain that further calls and refreshes through it will stop. Keep the row while pending. On success announce the result and refresh. An empty inventory reads “You haven’t authorized any apps in this workspace.” A host with connector sign-in disabled explains that separately.

Mount the [packaged Connected apps handler](backchannel-armorer-and-velveteen.md#connected-apps-and-grant-revocation) at `/host/connected-apps` and register its JSON-RPC route as `private-owned`. Pass the host’s admitted interactive session and MCP issuer. Enforce a live user membership and grant ownership on each operation and before releasing private output. Workspace administration is unnecessary for self-service. Even an administrator sees only grants they approved. A trusted local owner alone cannot enumerate hosted users’ grants.

The Velveteen route uses the packaged `ConnectedApps` component with `baseUrl="/host/connected-apps"`, the authenticated layout’s opaque scope and `aria-labelledby="settings-heading"`. The host owns the navigation, copy and management-origin registration. The library owns the Backchannel operations, generated Svelte bindings, consent wording, disclosure, confirmation and mutation state. The protected page does not need Bureau’s deployment-settings fetch or restart subscription.

In the installed browser test, open the route as a regular member, inspect the granted and currently usable scopes, and disconnect one of two grants belonging to the same client. Through the actual MCP endpoint prove that only the selected grant loses access. Check the active tab, another host instance, an unaffected connection, and a second signed-in person in the same workspace. For a final consumer check, confirm that the page is reachable from MCP setup and from desktop and mobile Settings.

## A fresh Velveteen refund app

A customer-support agent requests $42 back on an order. A person sees the order and amount on a Velveteen page and approves the displayed review. The app author writes the tool, chooses its public operations and renders the decision. The starter supplies the compiled pages and server lifecycle. This example assumes the app already has a merchant session, a refund ledger and a payment client. This is a proposed consumer example. Armorer’s tool definition, signing and resume, Bureau’s Reviews operations and Backchannel’s generic MCP mount exist today. The toolbox projection, host contributions, request authentication hook, service mounts and Svelte output below are additions.

### Define and expose the tool

In `src/server/refunds.ts` the only code that can submit money lives inside `execute`. An order and an amount are public inputs. The server adds a durable `refundId` before Armorer signs the call. The projection derives the public request schema from the strict input object, omits `refundId`, and adds the command envelope’s `commandId`. Providing a `refundId` to this public request is an error. The app declares its two public operation names in the same place it grants MCP access.

```ts
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';
import { reviewedToolOperations } from '@lostgradient/bureau/tool-operations';
import type { RefundServices } from './services';

export function refundOperations(services: RefundServices) {
  const issueRefund = createTool({
    namespace: 'demo',
    name: 'issue-refund',
    version: '1.0.0',
    description: 'Refund an order in USD.',
    input: z.strictObject({
      refundId: z.string().min(1),
      orderId: z.string().min(1),
      cents: z.number().int().positive(),
    }),
    metadata: { mutates: true, summary: 'Refund order {orderId} for {cents:usd-cents}' },
    policy: {
      beforeAdmission: () => ({
        allow: false,
        status: 'needs_approval',
        reason: 'Each refund needs approval.',
      }),
    },
    execute: (args) =>
      services.refunds.settleApproved(args, (intent) =>
        services.payments.refund({
          paymentId: intent.paymentId,
          cents: intent.cents,
          idempotencyKey: intent.providerKey,
        }),
      ),
  });

  const toolbox = createToolbox([issueRefund], services.approvalSigning);
  return reviewedToolOperations(toolbox, [
    {
      tool: issueRefund.id,
      request: 'demo.refunds.request',
      get: 'demo.refunds.get',
      intentId: 'refundId',
      intents: services.refunds,
      access: services.refundAccess,
      mcpExposable: true,
    },
  ]);
}
```

`RefundServices` collects ordinary app dependencies. `approvalSigning` contains a stable server-held `approvalSecret` and shared atomic `approvalStateStore`. The `beforeAdmission` hook requires a review even when a caller has a reusable grant. The proposed Bureau-owned `reviewedToolOperations` reuses the neutral toolbox integration for tool identity and schema information. It runs the tool through Bureau and resumes the exact signed arguments. It rejects argument edits and remembered grants for this decision.

The application supplies the following domain behavior.

- `services.refunds` supplies the domain’s public status/effect schema, transactional intent and balance reservation, and provider settlement. Its `settleApproved` verifies the signed arguments against the stored intent, claims the attempt, invokes the callback with the saved payment and provider key, and records the provider’s receipt. Only an admitted attempt is eligible for reconciliation. The app can implement the provider with the durable simulator for development. The [payment and recovery contract](#admission-payment-and-recovery) defines the crash cases.
- `services.refundAccess` maps a verified principal to requester, reader and reviewer permissions for this merchant. Bureau checks that policy on requests, reads, replays and review decisions. The refund’s public effect has `kind: 'refund'`, `refundId`, `orderId`, `cents`, `currency: 'USD'` and `status`. Bureau exposes only that allowlisted data. Approval requires a human reviewer credential with current authority. Sending `decisionSurface` or changing a browser flag conveys no authority.

### Serve and generate the catalog

The starter server mounts one handler. `src/lib/addresses.ts` exports `const apiPath = '/api'` for the server and browser. Velveteen strips the prefix once, so the same authenticated catalog serves JSON-RPC at `/api/jsonrpc` and MCP at `/api/mcp`. `createBureauHandler` already accepts `mcp`. Its current `authentication` option resolves API keys. The proposed `resolveRequestPrincipal` hook also lets the application verify its existing web session and enforce its cookie write guard. A model token resolves only to that model’s authority.

```ts
import { createBureauHandler } from '@lostgradient/bureau';
import { createApplication } from '@lostgradient/velveteen/server';
import { apiPath } from './src/lib/addresses';
import { refundOperations } from './src/server/refunds';
import { services } from './src/server/services';

// Use the compiled page generation and the app’s session hooks.
const application = await createApplication({
  publicOrigin: 'https://refunds.example.com',
  generation,
  hooks,
  mounts: {
    [apiPath]: () =>
      createBureauHandler(services.bureau, {
        authentication: { resolveRequestPrincipal: services.identity.resolveRequestPrincipal },
        contributions: refundOperations(services),
        mcp: { pathPrefix: '/mcp' },
      }),
  },
});

Bun.serve({ routes: application.routes, fetch: application.fetch });
```

A client connected to `/api/mcp` can send this MCP `tools/call` payload. The signed Armorer binding stays with Bureau.

```json
{
  "name": "demo.refunds.request",
  "arguments": { "commandId": "refund-request-17", "orderId": "order-1001", "cents": 4200 }
}
```

The command can return `{ refundId: 'rf_17', status: 'accepted' }` before the review exists. The caller reads `demo.refunds.get({ refundId: 'rf_17' })`. Once the status is `awaiting-approval`, link to `/reviews/${encodeURIComponent(reviewId)}` using its returned review ID. JSON-RPC and MCP retries with the same authorized intent return the original refund. A different amount on the same command ID conflicts.

For this app put the following in `scripts/generate-client.ts` and run `bun scripts/generate-client.ts` before compiling the pages. `developmentServices` is the app’s local test composition with a fake payment processor. Snapshotting inspects descriptors without executing a tool, starting a run, contacting a provider or using production secrets. The runtime and generator call the same `refundOperations` function. A contract test compares their snapshots. The contribution overload on `createBureauCatalogSnapshot` and `writeCatalogClient` are proposed.

```ts
import { writeCatalogClient } from '@lostgradient/backchannel/generator';
import { createBureauCatalogSnapshot } from '@lostgradient/bureau';
import { refundOperations } from '../src/server/refunds';
import { developmentServices } from '../src/server/development-services';

const snapshot = createBureauCatalogSnapshot({
  contributions: refundOperations(developmentServices),
});
await writeCatalogClient(snapshot, { directory: 'src/lib/generated', svelte: true });
```

The output includes a fetch client for the contributed operations and a `reviews.svelte.ts` entry with `ReviewsProvider`, `getReviewsHost`, `useReview` and `useApprovalDecision`. The composed snapshot gives `review.effect` its refund-specific type. Shared query, mutation and transport code comes from the portable Reviews bindings. The generated files contain no tool callbacks, payment dependencies, signed tokens or server imports.

### Approve the displayed review

The root layout’s server load verifies the web session using the application’s `requireSession`. The opaque cache scope changes when merchant, actor or authority changes. A response that contains this data is private.

```ts
import type { LayoutServerLoad } from './$types';
import { requireSession } from '../server/identity';

export const load: LayoutServerLoad = async (event) => {
  const session = await requireSession(event);
  event.setHeaders({ 'cache-control': 'private, no-store' });
  return { reviewScope: session.cacheScope, mayReviewRefunds: session.mayReviewRefunds };
};
```

In `src/routes/+layout.svelte`, one provider gives the page a same-origin client and an isolated query cache. The provider activates reads in the browser. An app can also seed a private server-rendered read with the authenticated request’s fetch. A scope change disposes the old client and its observers.

```svelte
<script lang="ts">
  import type { LayoutProps } from './$types';
  import { apiPath } from '../lib/addresses';
  import { ReviewsProvider } from '../lib/generated/reviews.svelte.ts';
  let { data, children }: LayoutProps = $props();
</script>

{#key data.reviewScope}
  <ReviewsProvider baseUrl={apiPath} scope={data.reviewScope}>
    {@render children()}
  </ReviewsProvider>
{/key}
```

In `src/routes/reviews/[id]/+page.svelte`, `useReview` follows the route ID and `useApprovalDecision` captures the displayed review ID and round. The page shows approval state and payment state separately. An attachment would be useful for a paged inbox sentinel. This detail page only needs a reactive read and an explicit click.

```svelte
<script lang="ts">
  import type { PageProps } from './$types';
  import {
    getReviewsHost,
    useReview,
    useApprovalDecision,
  } from '../../../lib/generated/reviews.svelte.ts';

  let { params, data }: PageProps = $props();
  const host = getReviewsHost();
  const detail = useReview(host, () => ({ id: params.id }));
  const decision = useApprovalDecision(host);
  const review = $derived(detail.data);
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
</script>

{#if detail.isError}
  <p role="alert">Couldn’t read this review.</p>
{:else if !review}
  <p role="status">Loading review…</p>
{:else if review.id === params.id && review.kind === 'tool-approval' && review.effect?.kind === 'refund'}
  {@const seen = { id: review.id, round: review.round }}
  <h1>Refund {usd.format(review.effect.cents / 100)} for order {review.effect.orderId}</h1>
  <p>Payment status: {review.effect.status}</p>
  {#if review.status === 'pending' && data.mayReviewRefunds}
    <button
      disabled={decision.isPending || detail.isFetching}
      onclick={() => decision.mutate({ seen, decision: 'approve', ...host.decisionProvenance })}
      >Approve refund</button
    >
  {/if}
  <p role="status">Review status: {review.status}</p>
  {#if decision.isError}
    <p role="alert">Couldn’t confirm the decision. Check the current review before trying again.</p>
  {/if}
{:else}
  <p>This page shows refund reviews.</p>
{/if}
```

The MCP panel can render the same control and import the same bindings. The browser provider sets `decisionProvenance` to `{ decisionSurface: 'reviews' }`. The panel provider takes the host bridge’s `CatalogTransport` in place of the browser base URL and supplies an empty provenance object, so this same click handler works there. A trusted parent must supply isolated reviewer authority on an explicit user gesture for that review and round. With only the requesting model’s credential the panel can display the review, and the server refuses approval.

The end-to-end acceptance test submits the MCP request, follows the returned IDs, and proves the provider has recorded zero effects before approval. Run the test once with a page click and once with a trusted panel click. Race both against the same round, then replay the original request. Assert one decision for that round, one refund ID and one provider-side refund for the original 4,200 cents. Repeat with a stale round, a requester attempting approval, and a provider acknowledgement lost after acceptance. The first two produce no new payment, and the last recovers the original provider receipt or displays `needs-reconciliation`.

## Refund operations on the wire

A merchant requests a USD 42.00 refund on `order-1001`. The proposed demo explicitly supports USD and positive safe-integer cents. The server looks up the original payment, currency, refundable balance, owner, and processor account. The caller supplies a stable command ID for this particular intent. Two legitimate partial refunds can have identical amounts. In this proposed wire example the host calls `loadReview` on a status change, displays the returned review, and calls `onReviewerApproval` only after an authorized user chooses Approve for that displayed round. A subsequent status read gives the payment outcome.

```ts
const accepted = await client['demo.refunds.request']({
  commandId: 'refund-request-17',
  orderId: 'order-1001',
  cents: 4200,
});

async function loadReview() {
  const refund = await client['demo.refunds.get']({ refundId: accepted.refundId });
  if (refund.status === 'awaiting-approval') {
    return client['bureau.reviews.get']({ id: refund.reviewId });
  }
}

async function onReviewerApproval(seen: ToolApproval) {
  return client['bureau.reviews.resolve']({
    id: seen.id,
    decision: 'approve',
    round: seen.round,
  });
}
```

| Operation | Contract |
| --- | --- |
| `demo.refunds.request` | Authenticated command. Bind `(merchant, commandId)` to one refund and a canonical digest of client-supplied intent. Validate authorization on every call, including replays. A matching retry returns the existing refund at its current status. Different input on that key yields `Conflict`. Return `accepted` and `refundId` while the review is being created. A caller may use JSON-RPC or an explicitly enabled MCP tool. |
| `demo.refunds.get` | Owner-authorized read by refund ID. Return the durable status, authorized display details, and the review locator when available. An unauthorized lookup follows Bureau’s resource-hiding convention. |
| `bureau.reviews.list/get` | Reuse the paged inbox and detail operations. Give refund tool approvals a small, allowlisted effect summary with refund ID, amount, currency and public status. Both surfaces can show an interruption or reconciled result via the same review reads. Credentials, provider keys and signed approval material stay server-side. |
| `bureau.reviews.resolve` | Existing command with `approve`, `deny`, or `reject`. Require the displayed round and refund-specific reviewer authority on the server for this tool. A reject requires a reason. The requesting agent cannot approve the refund with its request credential. Each refund requires its own approval. Broader Reviews capabilities for other tools and human waits are preserved. |

The `receipt` on a review describes the decision. It can be `applied` even for a landed denial, or `superseded` when policy re-gates the call. `rejected` is reserved in the current success schema. Only a confirmed payment record justifies “Refunded.” A review outcome that could not be written into the conversation calls for a status read and repair. [Existing review contract][reviews].

## Admission, payment and recovery

| Identity | Purpose |
| --- | --- |
| Merchant and `commandId` | Reserve one business intent. Pin the normalized order, amount, currency, payment reference and tool revision in its record. A different authenticated caller can see a replay only with authority to that refund. |
| `refundId` | Correlate the task, review, payment attempt, reconciliation, and audit. Keep a durable command binding or tombstone after the normal task receipt expires. |
| `runId`, `callId`, review ID and `round` | Identify the signed pending tool call and the exact approval the person saw. A re-gate increments the round under the same review ID. |
| Provider account and idempotency key | Identify one monetary effect across requests, processes, policy rounds, and upgrades. Persist a unique opaque key per refund and processor account before any provider request. |

**Request admission** uses one refund-store transaction to bind the command, reserve the refundable balance and enqueue a durable instruction to start the task. The instruction includes the refund ID, original owner and pinned tool arguments. Distinct intents competing for the last refundable cents cannot both reserve them. After commit a worker asks Bureau to start a deterministic task under a stable owner and command ID derived from the refund. The task reads the stored intent and invokes the pinned Armorer call under the requester’s revalidated authority. The run step returning `action_required` lets Bureau write `approval:<runId>:<callId>` to the session.

Bureau’s task-start ledger commits separately. Today it can return `pending` if a claimant dies before a run is observable. Extend keyed start to reserve a run/session identity durably before starting the engine. Persist that association with the refund while its start instruction is outstanding. A successor holding a new durable fence can finish only the same reservation, using an engine start keyed by the reserved run identity. Acknowledge the instruction only after confirming that admission. If a start has an ambiguous result, reconcile the reserved identity against the ledger and engine. Keep the completed binding with the refund past the [run ledger’s retention window][ledger] so even a very late replay finds the same run.

**Approval** comes from the page’s guarded JSON-RPC request or the panel’s host bridge. The host authenticates the reviewer. Checked ownership and reviewer capability apply to the refund through every transport. For hosts that share a credential between model tools and the panel, the trusted parent must mediate the exact user-approved decision with reviewer authority isolated from the requesting model. A host unable to supply that authority can still render the review. `decisionSurface` records display provenance. The page sends `reviews` and the panel uses the existing contract’s omitted value. The request never supplies a reviewer identity.

Bureau checks the displayed round and claims `(reviewId, round)` by compare-and-swap in shared durable storage before resuming. It rechecks the persisted round while holding the claim and resumes the original signed binding through the toolbox. If another caller holds the claim, read the existing outcome or show that resolution is in progress. Denial, revocation, expiry and cancellation before execution produce zero payments and release the reservation. A re-gate keeps the reservation for the replacement review. An amount or payment target change requires a new intent and approval. [Cross-process resolution tests][review-races].

**Payment execution** is admitted inside the tool callback after policy and approval succeed. Conditionally transition the refund to `submitting` with a durable attempt fence. Only its holder can write the result. Load immutable arguments and the saved provider key from the refund ledger. On provider acceptance, persist the provider refund ID and status. `provider-pending` holds the reservation. `succeeded` converts it into settled refunded balance. Definitive failure releases it. An unknown result retains it. Armorer’s idempotency helpers may reuse a completed local result. Their default cache supplies process-local atomicity. Multi-process execution requires storage-native conditional writes. [Armorer cache contract][tool-cache].

**Recovery** distinguishes the review claim from an admitted payment attempt. A crash after Bureau records “resolution started” can occur before Armorer admits the callback. That marker alone must never initiate a payment. A crash after a `submitting` record can occur on either side of provider acceptance. Consult the provider reference or retry the identical request with the persisted key only within the provider’s documented deduplication guarantee. Use a fenced reconciler to adopt its result and repair the local receipt, audit and review projection. If the effect cannot be established, expose `needs-reconciliation` and retain the intent and balance reservation. A user click, network reconnect, lease timeout or expired provider key never authorizes another submission. Bureau already reports interrupted approvals internally, and its attach-only peer recovery facility is specialized for journaled peer tasks. The refund ledger needs its own reconciliation. [Crash test][crash] and [peer recovery seam][peer].

The first acceptance environment uses a durable provider simulator with independent storage and configurable acknowledgement loss, settlement, and key expiry. Outbound attempts may exceed one. For each approved intent the provider ledger may contain at most one refund, and definitive success requires a matching provider receipt. Audit links actor, command, refund, run, review and round without recording payment credentials or approval tokens.

## Backchannel contract and generated clients

`defineOperation` remains the source of truth. Its `kind` describes unary versus stream versus subscription. The proposed `behavior.kind` describes read versus command semantics. Existing schemas, transport availability, access rules, fault codes, `destructive`, and `supportsDryRun` continue to mean what their producers declare. Add serializable behavior and MCP eligibility to the catalog snapshot and carry them into generated descriptors. A schema without behavior still gets its typed callable client. A producer opts in to paging, command handling, invalidation and subscriptions where it can state those guarantees.

These are the proposed `behavior` values on the existing Reviews definitions:

```ts
const reviewBehavior = {
  list: {
    kind: 'read',
    pagination: {
      items: 'reviews',
      cursorInput: 'pageToken',
      nextCursor: 'nextPageToken',
      total: 'total',
      cursorFilters: ['status', 'resolvedAfter'],
      itemKey: ['source', 'id'],
    },
  },
  get: { kind: 'read', key: ['id'] },
  resolve: {
    kind: 'command',
    observedInput: {
      read: 'bureau.reviews.get',
      when: { kind: 'tool-approval', status: 'pending' },
      key: 'id',
      revision: 'round',
    },
    invalidates: ['bureau.reviews.list', 'bureau.reviews.get'],
    conflictReasons: [
      'REVIEW_ROUND_CHANGED',
      'REVIEW_ALREADY_RESOLVED',
      'APPROVAL_OUTCOME_NOT_WRITTEN',
    ],
  },
} as const;
```

Validate references when constructing the catalog or generating from a snapshot. The list’s items must be an array, cursor input and next token must be compatible, and the total and identity fields must exist. The observed read and command must agree on their key and revision types after narrowing to the indicated review variant. Invalidation targets must resolve in the catalog. The panel tool subset must be a subset of the tools actually served. Generate fixtures for malformed references and for an independent catalog with different field names, proving there is no `bureau.reviews.*` naming convention hidden in the generator.

A generator run emits typed operation inputs/outputs, the operation-name map, runtime result decoders for these JSON operations, and a browser-safe factory taking a `CatalogTransport`. It can also emit an optional Svelte module for that contract. Preserve direct plain-client calls and existing REST bindings. Generate stream or subscription helpers only with a declared transport, event schema and cursor semantics. For MCP polling honor the adapter’s event bound and cursor. A transport with no live stream can provide refresh or bounded polling. A cursor for one filter or security scope can never resume another.

Normalize JSON-RPC numeric codes and MCP `isError`/`structuredContent` into an operation-specific typed result or fault. Validate untrusted data at both entry points, including the result that opens a panel. Preserve structured field-validation issues, `retryable` and `remediation`. For the three known review conflicts, put the exact token in `Conflict.data.reason` and human-readable detail in `message`. Update the producer, both decoders, fixtures and consumers together. Unrecognized reasons remain ordinary conflicts. A read may refresh. A write whose response was lost after dispatch yields an unknown outcome and `reconcile-first`, regardless of whether a transport marked the fault retryable. A known pre-dispatch rejection and a confirmed rejection remain distinguishable.

A keyed request such as `demo.refunds.request` also declares its replay key (`commandId`), returned resource (`refundId`), and status read (`demo.refunds.get`). If the reply was lost before the client learned the refund ID, the caller can repeat the exact saved command to recover the locator. An unkeyed decision uses the review locator it already has to reconcile.

## How Bureau consumes the toolbox integration

A proposed `operationsFromToolbox` integration selects versioned tool IDs and assigns explicit dotted operation names. It inherits the tool description and reusable input schema. The host supplies wire output schema, public fault mapping, access/owner policy, allowed transports and a trusted conversion from authenticated principal to tool authority. Registration rejects duplicate aliases, missing versions, unrepresentable outputs and ambiguous identities. Plugin contributions and panel eligibility are separate, explicit grants.

Bureau currently builds its snapshot from a fixed `BUREAU_HANDLER_OPERATIONS` list. Add one explicit host contribution seam for registration and snapshot generation. A composed deployment supplies the same projection descriptors to the handler, discovery, MCP mount and code generation. A disabled plugin contributes zero live operations. Generate the portable Reviews entry from the stable Bureau contract and the demo refund client from the demo-enabled composition. Reject naming collisions at startup. [Bureau snapshot][bureau-snapshot].

Choose the execution path from the tool’s declared behavior.

- Direct unary projection serves a JSON tool such as `demo:lookup-order@1.0.0` through `demo.orders.lookup` by dispatching a Backchannel operation and invoking `toolbox.execute`. Test the path with a plain input schema that preserves its wire value. Armorer also accepts non-Zod Standard Schema input with an explicit JSON Schema. The integration accepts such inputs only when their validation and wire representation can be preserved. Reject unsupported conversions and transforms that would execute twice. Declare what a policy denial or approval pause means to the caller. Raw approval tokens, arbitrary media and task handles cannot become accidental JSON successes.
- Reviewable projection serves `demo.refunds.request` as the Bureau-managed command described above. It pins the plugin tool and runs the exact pending call under the same toolbox policy on resume. Bind the server-owned refund ID in durable, validated call data so recovery can retrieve it. An opaque in-memory tool context alone cannot survive restart. Tool listing is never a reason to expose every tool or to execute a raw callback.

An external Armorer consumer can already import the MCP endpoint without another bridge. An Armorer-only host can continue to use its native MCP server for rich tool results, progress, elicitation and Tasks. Backchannel’s generic server handles the catalog route, including resource authorization, panel `_meta`, declared tools and catalog faults. Preserve the existing Weft-specific server. Each mounted tool name gets one registrar and one path to its side effect.

There is a specific consistency defect to address. The generic mount currently gives `readOnlyHint` only to non-destructive subscriptions, so Armorer imports a unary `bureau.reviews.list` as mutating. Derive `readOnlyHint` for declared reads and `destructiveHint` from the catalog’s destructive declaration. A command can mutate without being destructive. Unknown behavior stays conservative. Idempotence and external-world hints require explicit truthful declarations. Where supported, publish the output schema for the actual MCP success object and verify `structuredContent` against it. Preserve resource metadata, authenticated dispatch and both supported protocol eras. Test the full serve-to-import round trip. [Mount registration][mcp-registration] and [Armorer import policy][mcp-import].

## Generated Svelte and its two hosts

Use one TanStack Query cache per authenticated host scope. Construct the bindings through Svelte context at initialization. The following is the proposed internal TanStack mutation. Its public `useApprovalDecision` binding also owns the synchronous per-target guard and reconciles a lost response before enabling another submission. The action captures what the reader saw at click time. Only Bureau’s comparison at commit can fence a re-gate that happens after the fresh detail read.

```ts
function createApprovalMutation(host: ReviewsHost) {
  return createMutation(() => ({
    retry: false,
    networkMode: 'always',
    mutationFn: async ({ seen, ...choice }: ApprovalDecision) => {
      const current = await host.client['bureau.reviews.get']({ id: seen.id });
      if (current.kind !== 'tool-approval' || current.status !== 'pending') {
        throw reviewNoLongerPending();
      }
      if (current.round !== seen.round) throw reviewRoundChanged();
      return host.client['bureau.reviews.resolve']({ ...choice, id: seen.id, round: seen.round });
    },
    onSettled: (_value, _fault, { seen }) => host.invalidateReviewReads(seen.id),
  }));
}
```

`host` above belongs to one immutable workspace, caller and authority generation. Capture it before starting the command. A scope switch tears down its view and prevents a late read, receipt or error from appearing for another caller. `ApprovalDecision` requires `id` and `round` from a displayed tool approval. The generated paged read uses `createInfiniteQuery`, maps `pageParam` to `pageToken`, keeps `total` independent of loaded count, and stops at `nextPageToken === null`. The scope and effective query arguments belong in query keys. Reset the cursor on filter changes. Coalesce duplicate page requests, bound pending-panel scans, and retain that panel’s truncation indication.

The [Interborough example](#sharing-the-approval-control-in-interborough) shows the same handwritten action group using the generated command in two Svelte builds.

| Concern | Reviews page | Pending-review MCP App |
| --- | --- | --- |
| Calls and authority | Use `bureauTransport` with the existing write guard, identity and workspace. Preserve related engine-review and task cache invalidation after decisions. | Supply a `CatalogTransport` that uses `App.callServerTool` for the manifest’s `bureau.reviews.list/get/resolve` only. Enforce the subset in the host. The iframe receives no API credentials or direct network transport. |
| Initial data and observation | Read via the scoped client. Invalidate on Bureau/fleet events with the existing polling fallback. Server-rendered hosts may seed the matching request’s cache. | Validate `ontoolresult` and render it even when the host offers no `serverTools`. Seed a query cache only if principal, operation and arguments match. An uncorrelated result is a display snapshot. With server tools, refresh and perform bounded pagination. Never advertise SSE to this panel. |
| Interaction | Mixed inbox keys rows by source and ID, keeps pending/done counts and paged history, supports engine decisions and `bureau.tasks.respond` for human waits. A tool approval records `decisionSurface: 'reviews'`. | Keep Bureau approvals actionable, human waits informational and engine rows filtered. Keep rejection text, keyboard focus, theme and announcements across refreshes. If isolated reviewer authority or host tools are unavailable, show read-only details. |
| Recovery | Use the decision receipt or typed reason to invalidate and show the appropriate result. Show “Approved” until payment status warrants “Refunded.” | Use the identical decoder. Display the authorized effect summary, including `needs-reconciliation`. Teardown releases observers, timers and pending reads. It never submits a command. |

Use `{@attach activateResource(queue)}` when observation needs a DOM lease. Use `{@attach loadMoreWhenVisible(queue)}` on a paging sentinel with an accessible manual load-more action. The first attachment enables the query or live observer on mount and releases it on teardown. The second owns its `IntersectionObserver`. Reads use abort signals and discard late results from superseded generations even if the transport cannot cancel. Browser lifecycle code starts only in the browser. Server-side rendering uses an isolated request cache with key/scope-matched, serializable hydration data. Retain the last page on recoverable same-scope refresh errors and clear protected data on loss of authority. Commands run only from explicit user actions. A binding never starts a mutation from `$effect`, a visibility attachment or a reconnect.

## Sharing the approval control in Interborough

On Corvidae `975dd2d7857a`, the two surfaces already use Svelte and Cinder. The [Reviews approval pane][ib-approval-pane] renders an input and action buttons inside a selected detail pane. The [inspectors panel list][ib-panel-list] renders another set per item in a sandboxed iframe. Share the action group and the interpretation of a click. The surrounding pages have different jobs.

### The shared control

Add one handwritten `ReviewApprovalButtons` component and its `useToolApprovalActions` companion at the optional `@lostgradient/bureau-client/reviews/ui` entry. This is a proposed location in the already-planned browser client. Its only UI dependency is Cinder. Keep the generated `/reviews/svelte` entry usable by a fresh app with its own markup. Use a direct browser-safe export, and allow the planned client dependency explicitly in the plugin rules. Verify the ordinary client can bundle without Cinder or Svelte and neither UI build pulls in server code. The full Cinder `ApprovalCard` requires policy version and idempotency fields that these public review rows do not provide. The action group uses the existing Cinder buttons and preserves each view’s evidence and receipts.

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';
  import type { ToolApprovalActions } from './tool-approval-actions.svelte.ts';

  let {
    actions,
    label,
    note = '',
    children,
  }: {
    actions: ToolApprovalActions;
    label: string;
    note?: string;
    children?: Snippet;
  } = $props();
</script>

<div role="group" aria-label={label}>
  <Button
    mutating
    data-changes
    variant="primary"
    label="Approve"
    disabled={actions.disabled}
    onclick={() => actions.approve(note)}
  />
  <Button
    mutating
    data-changes
    variant="secondary"
    label="Deny"
    disabled={actions.disabled}
    onclick={() => actions.deny(note)}
  />
  {@render children?.()}
</div>
```

A host calls `const actionsFor = useToolApprovalActions(getReviewsHost())` during component initialization and passes `actionsFor(displayedReview)` to its controls. In Reviews, `reviews-panel.svelte` passes that value to `ApprovalPane` and the keyboard handlers. In the MCP App, `review-list.svelte` obtains the helper once and binds it separately to each displayed tool approval. The helper uses the proposed generated `useApprovalDecision(host)`. Its small handwritten portion translates UI choices into Bureau’s existing wire decisions. This is the core of that helper.

```ts
function forReview(review: ToolApproval) {
  const seen = { id: review.id, round: review.round };

  function send(choice: ReviewChoice) {
    if (!isActionable(review) || (choice.remember && !mayOfferRemember(review))) return;
    decision.mutate({ seen, ...choice, ...host.decisionProvenance });
  }

  function sendApproval(note: string, remember = false) {
    const reason = note.trim();
    send({
      decision: 'approve',
      ...(reason ? { reason } : {}),
      ...(remember ? { remember: true } : {}),
    });
  }

  return {
    get disabled() {
      return !isActionable(review);
    },
    get canRemember() {
      return mayOfferRemember(review);
    },
    approve(note = '') {
      sendApproval(note);
    },
    remember(note = '') {
      sendApproval(note, true);
    },
    deny(note = '') {
      const reason = note.trim();
      send(reason ? { decision: 'reject', reason } : { decision: 'deny' });
    },
    reject(note: string) {
      const reason = note.trim();
      if (reason) send({ decision: 'reject', reason });
    },
  };
}
```

`isActionable` reads current host authority, review kind/status/expiry, and command state for this exact scope, review and round. The command claims that target synchronously before its first await, including for a keyboard invocation in the same turn as a click. A lost response blocks further submissions until a read reconciles the outcome. The generated binding checks fresh detail before resolving and disables mutation retries. Bureau verifies the reviewer and compares the displayed round atomically. `mayOfferRemember` reads the current policy for that tool and host. Refund approvals always return false. The public review projection needs an explicit permission for remembering an eligible ordinary tool; its visibility cannot depend on parsing an English reason. For a refund, the server also rejects a crafted `remember: true`. Use the refund’s allowlisted amount, currency, order and payment status in both surrounding views.

Track the outcome in the host’s scope, keyed by review and round. The page subscribes to it in the inbox, so a warning can survive the decided row disappearing. The panel can announce the receipt in its live region. Applied, superseded, already resolved elsewhere, round changed, applied with a session-write warning, and unknown after dispatch have distinct treatments. Advance the selected page row only on a landed decision and only while that row is still selected. An old round’s receipt can never advance the replacement round. A payment receipt is the evidence for “Refunded.”

### Where each host uses it

In `approval-pane.svelte` replace the pending action group. This excerpt shows the decision area; retain the current input label, description, ID, copy and CSS in the implementation. The [list/detail owner][ib-reviews-panel] continues to hold a note across selection changes. Hold it by authenticated scope, review ID and round so a replacement approval cannot inherit the old draft. The armed A/D shortcuts call `actions.approve(note)` and `actions.deny(note)` for the displayed row. Enter continues to move focus into the pane.

```svelte
<script lang="ts">
  import { Button, Input } from '@lostgradient/cinder';
  import {
    ReviewApprovalButtons,
    type ToolApprovalActions,
  } from '@lostgradient/bureau-client/reviews/ui';

  let {
    actions,
    question,
    noteId,
    note = $bindable(''),
  }: {
    actions: ToolApprovalActions;
    question: string;
    noteId: string;
    note: string;
  } = $props();
</script>

<Input id={noteId} label="Note" optional bind:value={note} disabled={actions.disabled} />
<ReviewApprovalButtons {actions} label={question} {note}>
  {#if actions.canRemember}
    <Button
      mutating
      data-changes
      variant="ghost"
      label="Allow for the rest of this chat"
      disabled={actions.disabled}
      onclick={() => actions.remember(note)}
    />
  {/if}
</ReviewApprovalButtons>
```

In the inspectors plugin’s `pending-review/review-list.svelte` render that same control for a tool-approval row. Pass each row’s validated review and round into `actionsFor`. When the list only has a shaped view, retain its typed source review alongside that view. An opening snapshot lacking a verified round or sufficient authority is display-only. Keep the third button inside the labelled group so its accessible name and keyboard path survive.

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import {
    ReviewApprovalButtons,
    type ToolApprovalActions,
  } from '@lostgradient/bureau-client/reviews/ui';

  let {
    actions,
    title,
    openReject,
  }: {
    actions: ToolApprovalActions;
    title: string;
    openReject: () => void;
  } = $props();
</script>

<ReviewApprovalButtons {actions} label={`Decide ${title}`}>
  <Button
    variant="secondary"
    label="Reject with feedback"
    disabled={actions.disabled}
    onclick={openReject}
  />
</ReviewApprovalButtons>
```

`openReject` opens the existing panel editor and moves focus to the textarea. Send calls `actions.reject(draft)`. Cancel restores focus. Same-round refreshes preserve the keyed DOM and draft. A new round clears the old draft and requires a fresh choice. Human waits keep their informational rendering and inert controls. Engine reviews are filtered from this panel.

| Host responsibility | Reviews page | Pending-review MCP App |
| --- | --- | --- |
| Client and authority | Install the Reviews host inside the existing `WorkspaceLifetime` and `QueryClientProvider`. Use `bureauTransport` for the guarded composed `/jsonrpc` and send `decisionSurface: 'reviews'`. | Create a separate scoped provider inside the iframe with an allowlisted `App.callServerTool` transport. The panel omits `decisionSurface`. A trusted parent must mediate a human refund decision for this target. A model credential or `serverTools` capability alone only supports the read-only refund experience. |
| Queue and page state | Keep Waiting/Done, total and cursor semantics, the navigation count, source-qualified selection, navigation and linger/focus. Bureau and fleet events still invalidate reads with polling fallback. Preserve dependent task and engine invalidations with the app query client. | Keep `mountPanel`, `ontoolresult`, reconnect announcements, host theme, expiry, and `onteardown`. The generated read observes at the panel’s polling interval, limits scans to ten 100-item pages and signals truncation. Closing the panel cancels reads and timers. |

### Code the cutover removes

| Existing code | Removal condition |
| --- | --- |
| [`reviews-panel.svelte`][ib-reviews-panel] `decide` and `decisionSent`, `ResolveRequest`, [`index.svelte`][ib-reviews-index] `resolve`, and the two primary buttons in `approval-pane.svelte` | Remove approval payload construction, local double-send tracking, and branching on transport errors once the shared command handles the same turn, round and receipt cases. Retain row advancement, focus, warning presentation and the existing task-answer and engine paths. |
| [`reviews-data.ts`][ib-reviews-data] `resolveBureauReviewMutation`, `ResolveBureauReviewVariables` and its synthetic applied result | Replace with the generated decision and typed outcome. Keep `invalidateReviewQueries` for other writers. Move Waiting/Done reads to generated paging with matching cache keys for sidebar, Home and Health before deleting their query wrappers. |
| [Panel `app.ts`][ib-panel-app] `decide`, `resolve`, `structured` and the inline list/get/resolve calls; [`model.ts`][ib-panel-model] handwritten validators `isReview`/`isReviewList` and JSON-string searches `isRoundChanged`/`isOutcomeNotWritten` | Delete when both the opening result and bridge replies use generated runtime validators and typed faults. Replace the cursor loop and interval with a capped generated read; retain the cap, reconnect behavior and expiry updates. Remove the row’s `busy` bookkeeping once per-target command state handles it. The keyed draft, focus, notice and announcement still need an owner. |
| `src/lib/bureau-reviews.ts` wire helpers | Migrate callers by symbol before deletion. `run-wait.svelte` still uses `resolveBureauReview` and fault predicates; Chat and Audit still use `getBureauReview`. Human-wait error handling also uses `isReviewNoLongerWaiting`. Retire a helper when its final production caller switches. |

The inspectors panel stays registered at `ui://inspectors/pending-review/v1`. Preserve its opener, three-tool allowlist, host-side enforcement and sandbox. The [plugin’s current test][ib-panel-contract-test] scans source files for literal Bureau operation names. Generated calls move those literals out of the directory. Replace that assertion for this panel with equality between its generated operation subset and manifest, plus a built-panel bridge trace and a host refusal for a fourth tool. Keep the existing checks for the other panels.

Extend `applications/interborough/tests/e2e/31-reviews.spec.ts` and `tests/panels/pending-review.spec.ts` in that application. Run `bun run test:browser tests/e2e/31-reviews.spec.ts tests/panels/pending-review.spec.ts` from `applications/interborough`. Drive a refund from the page and once from the built iframe via the live Bureau endpoint. Assert that both show the same order and amount, send the round displayed, and produce the correct decision provenance. Race both views against one review using a durable test provider and confirm one recorded decision and one refund. Exercise a stale round, a lost reply, double click plus shortcut, switchover between caller scopes, denied reviewer authority, a read-only opening snapshot, and a same-round refresh while typing. Retain the keyboard, accessibility, sandbox and theme assertions. The existing panel browser test uses fixture host replies. The live race requires additional coverage.

I compiled the three Svelte excerpts above for server and browser with Svelte 5.57.0. A disposable DOM test mounted both excerpts with the same button component, the decision methods shown above, real Cinder and a recording mutation. It verified trimmed feedback, plain denial, the displayed round, page provenance, remembering only when allowed, and a read-only panel. That test exercises UI-to-command behavior. The live transport and durable race are separate acceptance gates.

## The Interborough refund race

This is a proposed Playwright integration test for the Interborough consumer. Alice opens the selected refund in Reviews and Bob opens the same refund in the built pending-review MCP App. Both have human reviewer authority for the same merchant. The requester has a separate agent credential. The processor holds settlement pending, so the test can distinguish an approval from a completed refund.

| Moment | First reviewer | Other reviewer |
| --- | --- | --- |
| Before the claim | Both see the same order, $42.00, and an enabled Approve button. | Both clicks submit the displayed review ID and round through their own transport. |
| One durable claim, no resume yet | The action is pending. | The request loses the claim. The proposed notice reads “Checking the decision…” and disables resubmission. A conflict alone cannot identify a winner. |
| Decision persisted, provider pending | “Approved.” Their own approval appears in the durable review. | An authorized reread says “Approved by Alice” or “Approved by Bob.” Reviews can show the receipt under Done; the panel announces it even as the item leaves the pending list. Neither surface declares the payment settled. |
| The provider settles | The public refund status becomes `succeeded` and can now read “Refunded $42.00.” | The same status is available through the authorized effect summary on `bureau.reviews.get`. A pending-only panel can remove the row. |

The existing page test drives a real host and searches for `refundedCents` in a conversation. The panel test drives the real sandbox but supplies fixture tool replies. For this test, keep their actual locators and sandbox. Load the panel via `resources/read` at `ui://inspectors/pending-review/v1`, and forward its three allowed calls through the trusted parent to the real MCP endpoint. `views.reviews.approve` scopes `getByRole('button', { name: 'Approve', exact: true })` to the selected `.ib-review-pane`. `views.panel.approve` scopes it to this order’s section inside `iframe[title="Pending reviews"]`. Both notices are surface-owned live regions that survive removal of a row.

`refundRace` below is proposed test infrastructure. It starts two distinct Bureau processes on the same durable backend and two isolated authenticated browser contexts. Each has its own client and tool runtime. Test-only storage barriers pause both resolvers immediately before their real compare-and-swap, then hold the winning resolver after its claim commits and before toolbox resume. They observe authenticated actor, transport, review and round at dispatch. They do not grant authority or choose the result of a write. The provider uses its own database and a unique test account per case. `refundsForAccount` reads actual monetary effects for the whole account; it never filters by the application's refund ID or idempotency key.

```ts
for (const first of ['reviews', 'panel'] as const) {
  test(`one refund when ${first} claims the review first`, async ({ refundRace }) => {
    const other = first === 'reviews' ? 'panel' : 'reviews';
    const order = await refundRace.createPaidOrder({ cents: 10_000, currency: 'USD' });
    const request = { commandId: crypto.randomUUID(), orderId: order.id, cents: 4_200 };
    const { refundId } = await refundRace.requestAsAgent(request);
    const { reviewId, round } = await refundRace.waitForReview(refundId);
    const views = await refundRace.openReviewers({ reviewId, reviews: 'Alice', panel: 'Bob' });

    for (const view of Object.values(views)) {
      await expect(view.review).toContainText(order.id);
      await expect(view.review).toContainText('$42.00');
      await expect(view.approve).toBeEnabled();
    }
    expect(await refundRace.provider.refundsForAccount(order.account)).toEqual([]);

    const gate = await refundRace.holdClaim({ reviewId, round });
    try {
      await Promise.all([views.reviews.approve.click(), views.panel.approve.click()]);
      const arrivals = await gate.bothArrived();
      expect(new Set(arrivals.map((arrival) => arrival.processId)).size).toBe(2);
      expect(arrivals).toHaveLength(2);
      expect(arrivals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            transport: 'jsonrpc',
            actor: 'Alice',
            id: reviewId,
            round,
            decision: 'approve',
          }),
          expect.objectContaining({
            transport: 'mcp',
            actor: 'Bob',
            id: reviewId,
            round,
            decision: 'approve',
          }),
        ]),
      );
      await gate.allowClaim(first); // Hold the winner immediately after its durable claim.
      await gate.waitForClaimCommit(first);
      await gate.allowClaim(other);
      await expect(views[other].notice).toContainText('Checking the decision');
      expect(await refundRace.provider.refundsForAccount(order.account)).toEqual([]);
      await gate.allowResume(first);
    } finally {
      await gate.releaseAll();
    }

    const winner = first === 'reviews' ? 'Alice' : 'Bob';
    await expect(views[first].notice).toContainText('Approved');
    await expect(views[other].notice).toContainText(`Approved by ${winner}`);
    await expect.poll(() => refundRace.refundStatus(refundId)).toBe('provider-pending');

    await refundRace.provider.settlePending(order.account);
    await expect.poll(() => refundRace.refundStatus(refundId)).toBe('succeeded');
    expect((await refundRace.requestAsAgent(request)).refundId).toBe(refundId);
    await refundRace.drainWork(refundId);
    expect(await refundRace.resolveCalls(reviewId, round)).toHaveLength(2);
    expect(await refundRace.recordedDecisions(reviewId, round)).toEqual([
      {
        decision: 'approve',
        actor: winner,
        ...(first === 'reviews' ? { decisionSurface: 'reviews' } : {}),
      },
    ]);
    expect(await refundRace.admittedExecutions(refundId)).toBe(1);
    const receipt = await refundRace.paymentReceipt(refundId);
    expect(await refundRace.provider.refundsForAccount(order.account)).toEqual([
      {
        id: receipt.providerRefundId,
        chargeId: order.chargeId,
        cents: 4_200,
        currency: 'USD',
        status: 'succeeded',
      },
    ]);
  });
}
```

The proposed file is `applications/interborough/tests/e2e/refund-approval-race.spec.ts`. Once added, run `bun run test:browser tests/e2e/refund-approval-race.spec.ts` from the application workspace. Both arrival records correspond to actual resolve calls. Each case also checks that the losing surface only rereads after the conflict and neither browser submits a second decision. `drainWork` waits for both hosts’ outstanding work for the intent, including durable admission and reconciliation instructions, to finish. On failure, fixture teardown releases barriers and closes clients and processes. A $100.00 original charge can accommodate two $42.00 refunds, so an over-balance check cannot accidentally make this test pass. The single processor credit, amount, original charge and matching provider receipt establish the monetary result. A separate crash test loses the processor’s acknowledgement after acceptance and restarts the worker; transport attempts may repeat there, but the surviving provider record must be the same.

The distinct-actor race deliberately produces one losing write. Bureau compares the principal as part of a same-decision claim. Identical decisions from the same principal can receive an in-progress conflict or, on the supported persisted session path, the earlier result. A disappeared review can also require an authorized detail read. Counting successful HTTP or MCP replies would give the wrong invariant. The [existing Bureau claim and replay tests][race-bureau] document that distinction.

I exercised the lower-level boundary in a disposable test using the current checkout’s real Bureau and Armorer code, two Bureau instances in one operating-system process, and an independently opened SQLite file that appended every monetary callback with no uniqueness constraint. Both forced orders produced one approval audit entry for the winner and one 4,200-cent row. The existing same-principal overlap/replay test also passed. The actual two-process, page-plus-panel scenario above is an acceptance test for the proposed features.

## Consumer work and verification

The [package dependency map](backchannel-armorer-and-velveteen.md#dependencies-between-deliverables) describes the reusable prerequisites. The following units close against Interborough and Bureau.

| Proposed child | Blocked by | Completion evidence |
| --- | --- | --- |
| Refund ledger and execution | — | Using two processes and a separately durable fake provider, identical commands deduplicate, conflicting payloads fail, balance is reserved atomically, and settlement or reconciliation obeys the provider ledger after restart. Exercise the admitted tool in isolation. |
| Bureau Reviews contract | Behavior contract | Declare list/get/resolve behavior, typed conflict reasons, round enforcement for the refund and safe interruption/effect fields. Exercise owner, operator and unauthorized actors, including a requesting agent attempting resolution. |
| Refund request and review admission | Toolbox projection, Refund ledger and execution, Bureau Reviews contract | Expose request/get. The refund transaction enqueues a durable start. A fenced successor can finish the same reserved run/session after worker death. Its deterministic task opens one signed review linked to the intent. Retrying across every admission boundary finds the same refund, run, and review, including after ordinary receipt expiry. Refund approval, denial and re-gating produce the specified transitions. |
| Reviews page adoption | Generated Svelte bindings, Bureau Reviews contract | The real `/reviews` route uses the shared output. Mixed-source selection, paging and counts, guarded decisions, human answers, focus and event-driven refresh still pass. |
| MCP panel adoption | Generated Svelte bindings, Bureau Reviews contract, MCP behavior and conformance | Drive the built iframe through the host bridge using the same bindings. Check the manifest against the generated operation subset and against calls at runtime. Check three-tool isolation, seeded read-only rendering, bounded paging, scope/teardown, keyboard operation and accessible status announcements. |
| End-to-end proof | Refund request and review admission, Reviews page adoption, MCP panel adoption | Execute the cross-surface and crash matrix below against the same durable backend. Extend the real-client smoke and golden scenarios here. Record source revision, commands, protocol eras, actual client used, and results. |
| Interborough catalog coverage | Reviews page adoption | Inventory the complete application by catalog and protocol, migrate eligible call sites by domain, and retain the named exceptional transports. No unclassified call site or second write path remains. |
| Velveteen-hosted Reviews | Reviews page adoption, Velveteen host and load integration | Deep-link to the candidate page through Interborough’s real listener. Verify authorized HTML, scoped hydration, cancellation, revocation and explicit resolution through the guarded composed endpoint. |
| Interborough route parity | Velveteen-hosted Reviews | A live-derived inventory maps every existing document pattern to a Velveteen page and a passing browser assertion. Inspect both manifest projections and the separate host method/path policy inventory. Keep the panel sandboxed. |
| Installed application cutover | Interborough route parity, Interborough catalog coverage, End-to-end proof | Switch document dispatch, remove the superseded router and shell fallback, and exercise the installed executable with the source tree absent. Verify page and panel refund approval, guarded APIs, assets, sockets, rebuilding and retirement. |

### Cross-surface acceptance

Run the existing `/reviews` page against a real host. Load the built `ui://inspectors/pending-review/v1` page via the mounted MCP resource and forward its allowed calls through `/bureau/mcp`. Use two Bureau processes sharing durable storage. Keep the fake provider in a separate durable store so it survives killing either Bureau process. Inject barriers before dispatch, after decision claim, before provider send, after provider acceptance and before local receipt/session commit. Count provider refunds, decision records, task admissions and review rounds independently of network attempts or what the UI displays.

| Scenario | Pass condition |
| --- | --- |
| Lost or duplicate request | An exact replay, including after ordinary task receipt expiry, yields the same refund. Changed cents conflict. Kill the first worker on either side of task admission. Recovery creates at most one task and one review and eventually locates them on the healthy backend. |
| Either surface approves | Fresh refund per surface. Click the real Approve button. Its submitted ID and round match the displayed review. Both views converge, one durable decision exists, and the provider ledger contains one matching refund. Preserve each surface’s provenance. |
| Concurrent decisions | Release two requests for the same round on separate processes. Two approvals yield one payment. A denial winning an approve/deny race yields zero. A captured old round released after a re-gate leaves the replacement pending and yields zero. |
| Authority changes | A request credential, a different merchant or a revoked reviewer cannot resolve or learn protected details. The run’s original authority is revalidated on resume. A remembered grant or forged surface field cannot authorize the refund. |
| Unknown provider outcome | Kill the worker after the provider records acceptance and before local settlement. Confirm the reconciler adopts that same external refund and finishes the local record. If the provider cannot establish the outcome and deduplication has expired, retain `needs-reconciliation`. Repeated calls and restarts never issue another refund. |
| Outcome write fails | Induce a session outcome write failure after the effect. Both transports convey `APPROVAL_OUTCOME_NOT_WRITTEN`. Both UIs direct the reader to status and recover without another submission. A provider-pending response never renders as “Refunded.” |
| Amount and retention | Reject a changed amount on replay, prevent excess cumulative refunds under concurrent distinct requests, and permit two distinct partial refunds within the remaining balance. Delayed/reordered provider evidence cannot overwrite a terminal state. |
| Tool and panel interoperability | An Armorer client imports the served catalog with the stated annotations. The sandboxed panel cannot call the refund-request operation through its bridge. An opening list result can render read-only. “Show pending approvals” has zero resolve calls in the recorded client scenario. |
| Interaction and build | Page and panel both pass browser accessibility checks. Draft/focus survive refresh, scoped data clears when identity changes, disposed observers publish nothing, server rendering performs no browser work, and both builds import the same generated source. |

### Verification commands

These commands are implementation gates. The current deliverable is the spec. Run the affected command from the named directory, with new tests included in the existing package lanes.

| Directory | Gate |
| --- | --- |
| `packages/backchannel`, `packages/backchannel-mcp`, `packages/armorer` | In each affected workspace run `bun run typecheck` and `bun run test`. Include the independent-catalog generation fixture, projection negative cases and both-era MCP round trip in the owning suites. |
| `packages/bureau` | `bun run test` for catalog, actor, claim, receipt and wire-golden checks. `bun run test:slow` for actual process-death/recovery against durable storage. |
| `applications/interborough` | `bun run generate:bureau-client`, `bun run typecheck`, `bun run test`, `bun run build` and `bun run test:browser`. Commit generated sources with their producer. Running generation again must yield identical bytes. The new browser proof must be collected by the configured suite. |
| `applications/interborough` | `bun run smoke:claude-code-mcp` exercises the host’s real-client smoke entry. For an explicit desktop interoperability claim, use `bun run smoke:claude-desktop-panels` and record the observed interaction in that client. |
| Repository root | `bun scripts/chef/focused-checks.ts` for the changed workspaces, including any added client/runtime packages and the demo plugin. Apply the repository’s targeted CI gate for wire contracts and the required Interborough/Cinder design review for UI changes. |
| `packages/velveteen` | `bun run test:server`, `bun run test:security` and `bun run test:browser` cover request and hydration semantics. Use `bun run test:navigation` for route parity, `bun run test:build` and `bun run test:package-consumer` for build boundaries. Add the mounted fixture to an owning suite and run its `bun run test` as well. The bare starter must build without either optional integration. |
| `applications/interborough` | For the framework cutover, also run `bun run test:slow`, then `bun scripts/test-installed-release.ts --archive "$INTERBOROUGH_RELEASE_ARCHIVE"` using the archive produced by the candidate build. Include the native Reviews deep link and approval in that harness. Run `bun run build` and `bun run test:browser` against the application graph for both page and panel. |

[client]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/backchannel/src/client/catalog-client.ts
[bureau-snapshot]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/http/bureau-catalog-snapshot.ts
[generator]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/scripts/generate-bureau-client.ts
[mcp-mount]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/backchannel-mcp/src/operation-tools.ts
[armorer-mcp]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/armorer/src/integrations/mcp/index.ts
[persist]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/approval-state-records.ts#L214-L249
[claims]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/review-decision-record.ts#L3-L53
[demo]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/plugins/demo/src/tools.ts
[page-test]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/tests/e2e/31-reviews.spec.ts
[panel-test]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/tests/panels/pending-review.spec.ts
[dependency-rules]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/scripts/plugin-dependency-rules.ts
[reviews]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/http/bureau-reviews-operations.ts
[ledger]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/command-ledger.ts#L3-L73
[review-races]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/review-resolution-multi-instance.test.ts#L460-L540
[tool-cache]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/armorer/src/idempotency/create-tool-result-cache.ts#L36-L46
[crash]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/approval-interrupted-resolution.slow.test.ts#L48-L92
[peer]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/bureau/src/bureau-types/reviews.ts#L203-L229
[mcp-registration]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/backchannel-mcp/src/operation-tools.ts#L271-L307
[mcp-import]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/armorer/src/integrations/mcp/tools.ts#L633-L650
[velveteen-build]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/packages/velveteen/src/build/index.ts
[velveteen-bureau-transport]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/lib/bureau-transport.ts
[velveteen-lifetime]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/app/app.svelte
[velveteen-composed]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/host/composed-json-rpc.ts
[velveteen-authority]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/host/host-authority.ts
[velveteen-release]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/scripts/test-installed-release.ts
[host-route-policy]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/host/host-route-policy.ts
[identifiers]: https://github.com/stevekinney/corvidae/blob/e1e8568e9b3ddebdc8e7a3f8b25f9559d817570e/applications/interborough/src/lib/identifier-paths.ts
[ib-approval-pane]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/applications/interborough/src/routes/reviews/approval-pane.svelte#L105-L142
[ib-reviews-panel]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/applications/interborough/src/routes/reviews/reviews-panel.svelte#L361-L398
[ib-reviews-index]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/applications/interborough/src/routes/reviews/index.svelte#L173-L232
[ib-reviews-data]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/applications/interborough/src/routes/reviews/reviews-data.ts#L184-L242
[ib-panel-app]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/plugins/inspectors/src/pending-review/app.ts#L107-L191
[ib-panel-list]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/plugins/inspectors/src/pending-review/review-list.svelte#L31-L101
[ib-panel-model]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/plugins/inspectors/src/pending-review/model.ts#L85-L129
[ib-panel-contract-test]: https://github.com/stevekinney/corvidae/blob/975dd2d7857aea54daea88708479f8cbfe3d802a/plugins/inspectors/src/plugin.test.ts#L42-L59
[race-bureau]: https://github.com/stevekinney/corvidae/blob/8bb376da67e1261c52c5a07cceadc478ba261f42/packages/bureau/src/review-resolution-multi-instance.test.ts#L461-L520
