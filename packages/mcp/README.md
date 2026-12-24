# Protected MCP HTTP

`@lostgradient/mcp/http` wraps a Fetch dispatcher with protected-resource discovery and bearer admission. Configure a canonical HTTPS origin, resource path, external issuer, advertised scopes, a verifier, and a current-principal resolver. For local development, the origin, issuer, hosted OAuth resource and device `verificationUri` may also use `http:` on `localhost`, `127.0.0.1` or `[::1]`; every other host needs `https:`. The verifier must authenticate the token using the issuer's keys or authenticated introspection and return its issuer, audience, subject, scopes, and expiration in Unix milliseconds. The principal resolver must consult current membership and return its delegable scopes. The handler checks the configured issuer, audience, and expiration and does not accept cookies or API keys as bearer credentials.

The dispatcher receives the verified grant. Immediately before invoking an operation, await `context.requireScopes(requiredScopes)` and return `decision.response` when `decision.ok` is false. When it succeeds, use `decision.principal` for that operation. The decision resolves current membership and refuses canceled requests; a missing scope produces an upgrade challenge only when the principal can delegate it. The dispatcher owns operation authorization and must propagate the request's cancellation signal to its work. Response streams are cancelled on client cancellation and their chunks are released only while the token and membership remain current. Public discovery URLs always use the configured origin, never forwarded host headers. `allowedOrigins` admits browser origins; by default no browser origin is admitted. `maximumRequestBytes` bounds request bodies and defaults to one mebibyte. `maximumBearerTokenLength` is a positive integer credential-length ceiling checked before verification and defaults to 8192 characters.

## Shared request controls

Import `createRequestAdmission`, `createRedisAdmissionStore`, or `createMemoryAdmissionStore` from `@lostgradient/mcp/http`, and pass the admission object as `createProtectedHttpHandler({ admission, ... })`. Redis needs only an `eval(script, { keys, arguments })` client interface; the host owns connection credentials and reconnection. Redis scripts atomically prune sliding windows and manage uniquely identified concurrency leases using Redis's clock. The memory store is for one process and removes expired windows and leases on access. Neither store falls back to unlimited access on failure.

```ts
import { createMemoryAdmissionStore, createRequestAdmission } from '@lostgradient/mcp/http';

const admission = createRequestAdmission({
  store: createMemoryAdmissionStore(),
  namespace: 'equipment-mcp',
  onStoreFailure: (operation) => console.error('Admission state unavailable:', operation),
  network: { maximumRequests: 120, windowMilliseconds: 60_000 },
  request: { maximumRequests: 300, windowMilliseconds: 60_000 },
  failedAuthentication: { maximumRequests: 10, windowMilliseconds: 60_000 },
  maximumConcurrent: 100,
  leaseMilliseconds: 60_000,
  clientKey: () => 'trusted-client-address',
});
void admission;
```

Replace the example's `clientKey` with the application's trusted peer-address resolver. Do not use bearer credentials, cookies or unchecked forwarding headers as keys. Use a distinct namespace for each resource and policy; all hosts sharing one policy use the same namespace and limits. Authenticated budgets and slots are isolated by issuer, tenant and subject. Discovery and preflight bypass admission. Network attempts are counted before authentication; rejected authentication consumes a separate client budget. Exhausted budgets return `429` with `Retry-After`; unavailable state returns `503` without underlying errors or keys.

Concurrency slots cover request-body reading, dispatch and the complete response stream. They renew every third of their lifetime, so idle subscriptions can remain open; abort, body cancellation, completion and errors release them. Renewal failure or expiry aborts the dispatch signal and cancels the response stream. Dispatchers must honor that signal. A crashed process's slots expire. Admission does not replace operation scope checks or object ownership checks. OAuth endpoints use the same store through `createOAuthAdmission` below; protected-resource admission does not intercept issuer routes.

Run the direct regressions with `bun scripts/bun-test.ts packages/mcp/src/admission.test.ts packages/mcp/src/http.test.ts`. The real Redis contract is `bun scripts/bun-test.ts packages/mcp/src/admission-redis.integration.test.ts`. Run it in CI or on a disposable worker. The fixture starts and cleans up its own `redis-server` when installed, otherwise a disposable Docker Redis container; it fails when neither is available and never connects to an external or production Redis.

`createOAuthAdmission` from `@lostgradient/mcp/oauth` accepts the same `store`, `namespace`, `clientKey` and `onStoreFailure` options plus `categories`, a record of `authorize`, `register`, `tokenNetwork`, `tokenClient` and `revoke` budgets. Each budget has `maximumRequests` and `windowMilliseconds`. Pass it as `admission` to either `hostedOAuth` overload. Authorize GET and POST share their network budget; registration, token and revocation are checked before their handlers parse input. Token client budgets are checked inside the existing token parser after duplicate parameters are rejected and before client authentication. Issuer discovery remains public. Token revocation awaits `notifyGrantRevoked` after durable revocation, so cross-host observers can close live streams; a failed notification returns a server error, and retrying the revocation can deliver it again. A reused refresh token also revokes the grant and calls `notifyGrantRevoked`, but the client's `invalid_grant` answer does not wait for it: a failure goes to `reportError`, which defaults to `console.error`, and nothing delivers that notice again. On a runtime that stops work once the response is sent, such as a Cloudflare Worker outside a Durable Object, the listener must keep its own work alive, for example with `waitUntil`.

`@lostgradient/mcp/oauth` supplies `hostedOAuth` and an `OAuthStore`. Supply the issuer and resource URLs, scope descriptions, explicit starting scopes, storage, and application functions for the browser session, sign-in, and current membership. Mount the returned Fetch handler at the issuer and pass its `verifyAccessToken` to the protected HTTP handler. Each consent creates its own grant, and the verifier checks current membership before admitting a token. Store credentials only in the issuer; never put browser cookies, client secrets, or verifiers in application logs.

When the hosted profile is configured by a catalog (`profile.configure({ origin, resourcePath, scopes })`), `configure` also accepts `additionalScopes`, a name-to-description map for scopes the application enforces on routes the catalog does not know about. The issuer's scopes are the catalog's followed by the additional names, and discovery, the consent page, `listConnectedApps` and `/oauth/authorize` use them. The profile's own `scopeDescriptions` must still describe exactly the catalog's scopes and must not describe an additional one, or `configure` throws `TypeError('Scope descriptions must match the catalog')`. `configure` throws `TypeError('Invalid OAuth configuration')` for an additional name equal to a catalog scope or outside the scope pattern, or for an empty or whitespace description. A client starts with an additional scope only when the profile's `defaultScopes` lists it, and holds one only when the principal's `delegableScopes` lists it. Pass the same `additionalScopes` to every `configure` call for a resource: a later call without them lists an existing grant with the bare scope name instead of its description.

Each time `verifyAccessToken` accepts a token, the issuer records the grant's last use, at most one write per grant per minute. `listConnectedApps` returns it as `lastUsedAt`, an ISO 8601 string, or `null` for a grant that has never been used (including grants stored before this field existed, which are not rewritten). A failed write never rejects the token. Pass `now` (a function returning epoch milliseconds, defaulting to `Date.now`) to `hostedOAuth` to supply the clock.

The `./oauth` entry also runs on Cloudflare Workers, and it requires the `nodejs_compat` compatibility flag because it statically imports `node:dns/promises` and `node:net`.

Client-ID metadata documents require a DNS lookup before their URL is fetched, and the issuer validates every returned address before making the HTTPS request. Under workerd the default lookup is `createDnsOverHttpsLookup()`, exported from `./oauth`. It sends one `A` and one `AAAA` `GET` query (`accept: application/dns-json`) through `fetch`, returns every `A` and `AAAA` answer from both, skips CNAME and other records, and rejects the whole lookup if either query fails, returns a malformed answer or times out. Everywhere else the default stays the system resolver. The workerd runtime's own `node:dns/promises` is not used because it swallows a failed query and would hide an address from that validation.

`createDnsOverHttpsLookup(options?)` takes `endpoint` (an `https:` URL, defaulting to `https://cloudflare-dns.com/dns-query`; anything else throws a `TypeError`), `fetchImpl` (defaulting to `fetch`) and `timeoutMilliseconds` (defaulting to 5,000). The client's hostname is sent to the DNS endpoint's operator, so set `endpoint` if that operator must not see it. A `clientMetadataDocumentFetch.lookupImpl` you supply is always used as given and must return the complete address set. Its type, `DnsLookupAllFunction` (exported from `./oauth`), is `(hostname, { all: true, verbatim: true }) => Promise<{ address: string; family: number }[]>`, which `createDnsOverHttpsLookup()` returns.

`@lostgradient/mcp/oauth/postgres` supplies `createPostgresOAuthStores`, backed by the existing PostgreSQL storage adapter. That entry is the only one that needs `@lostgradient/storage-postgres` and `pg`; both are optional peer dependencies, so a consumer of `./oauth` alone (a Worker, for one) installs neither. Point each instance at the same primary and table and dispose the returned store when the host stops. Run `bun run --cwd packages/mcp test:oauth:postgres` with a loopback PostgreSQL URL in `WEFT_TEST_POSTGRES_URL`, or with `initdb` and `pg_ctl` on `PATH`, to exercise the live cross-instance contract.

The same entry provides `createPostgresGrantRevocationChannel`. Pass its `publish` callback to the hosted issuer as `notifyGrantRevoked` and its `subscribe` callback to the protected HTTP handler as `subscribeGrantRevocation`. Dispose the channel on shutdown. A lost notification cannot release private output because the handler rechecks the durable grant before each chunk.

## Device authorization grant

A command-line client that cannot receive a browser redirect signs in with the OAuth 2.0 device authorization grant (RFC 8628): it shows a short code, and a signed-in member approves it on a page of your application. The grant is off until you pass `deviceAuthorization` to `hostedOAuth`, in either the direct or the profile form.

| Option | Meaning |
| --- | --- |
| `verificationUri` | Your page's `https:` (or loopback `http:`) URL, with no query or fragment. |
| `permittedScopes` | The issuer scopes a device may ask for. At least one. |
| `codeLifetimeSeconds` | 60 to 1800. Default 600. |
| `intervalSeconds` | Seconds between polls, 1 to 60. Default 5. |
| `userCode.alphabet` | At least 16 `A-Z0-9` characters, none repeated. Default `BCDFGHJKLMNPQRSTVWXZ`. |
| `userCode.length` | 6 to 16. Default 8. |

A value outside these makes `hostedOAuth` throw `TypeError('Invalid OAuth configuration')`. A permitted scope the issuer does not have throws the same where the scopes are known: the direct call, or the profile's `configure`. A profile object carries `deviceAuthorization: true` exactly when the grant is configured.

### Endpoints

Discovery adds `device_authorization_endpoint` and `urn:ietf:params:oauth:grant-type:device_code`. A client registers with that grant type; when it holds nothing else but `refresh_token` it needs no `redirect_uris`. A client ID metadata document may list the grant too, but still needs its redirect URIs.

`POST /oauth/device_authorization` takes a form body with `client_id`, `client_secret` for a confidential client, and optionally `scope`, `resource`, `harness` and `host` (labels of at most 100 characters that your page can show). It answers `device_code`, `user_code` (grouped in fours, such as `BCDF-GHJK`), `verification_uri`, `verification_uri_complete`, `expires_in` and `interval`. Without a `scope` it records the starting scopes that are also permitted. Refusals are `invalid_client`, `unauthorized_client`, `invalid_request` and `invalid_scope`.

The client then polls `POST /oauth/token` with that `grant_type`, its `device_code`, its client authentication and optionally `resource`. It receives `authorization_pending`, `slow_down` (the interval grows by five seconds), `access_denied`, `expired_token`, `invalid_grant`, or the tokens, once. Refreshing them works as for any grant, and needs `resource`. Only hashes of the codes are stored; expired and denied code records are not purged.

### Approving a code

The issuer has three functions for your page. `identity` is the session's `{ subject, tenant }`. Approving also needs `stillSignedIn`, which looks the session up again: the approval is written first, the device is told `authorization_pending`, and the code can be redeemed only once it answers `true`. The same function is required of the identity `session` returns, for browser consent. The user code is accepted in either case, with or without spaces and hyphens.

| Function | Result |
| --- | --- |
| `lookupDeviceCode(userCode, identity)` | `null` for an unknown, expired or decided code, else `{ clientName, harness, host, permissions, expiresAt }`. Rejects `Error('Forbidden')` when the identity has no principal. A request that named no scope lists only what the identity delegates. |
| `approveDeviceCode(userCode, identity)` | `'approved'`; `'forbidden'` without a principal or without delegation of what was asked; `'unavailable'` for an unknown, expired or decided code, or a session no longer signed in. |
| `denyDeviceCode(userCode, identity)` | `'denied'` or `'unavailable'` (which an identity with no principal also gets). |

Without the grant configured they answer `null`, `'unavailable'` and `'unavailable'`. Approval lists the grant in `listConnectedApps` at once, and `revokeConnectedApp` ends it whether or not the client has collected its tokens.

Your page must protect approve and deny like any other session action: authenticate the member, require a same-origin `POST` with your CSRF defense, and show what `lookupDeviceCode` returns before asking for a decision. A user code is short, so guessing it needs its own rate limit on lookup, approve and deny; the issuer does not apply one.

```ts
import { hostedOAuth, type OAuthStore } from '@lostgradient/mcp/oauth';

declare const store: OAuthStore;
/** The signed-in member of a request that passed your CSRF check, or null. */
declare function signedInMember(request: Request): Promise<{
  subject: string;
  tenant: string;
  binding: string;
  stillSignedIn(): Promise<boolean>;
} | null>;

const issuer = hostedOAuth({
  issuer: 'https://example.com',
  resource: 'https://example.com/mcp',
  scopes: ['events:receive'],
  startingScopes: ['events:receive'],
  scopeDescriptions: { 'events:receive': 'Receive events' },
  store,
  identity: {
    session: signedInMember,
    signIn: async () => new Response(null, { status: 401 }),
    principalForGrant: async () => ({ delegableScopes: ['events:receive'] }),
  },
  deviceAuthorization: {
    verificationUri: 'https://example.com/device',
    permittedScopes: ['events:receive'],
  },
});

export async function decide(request: Request): Promise<Response> {
  const member = await signedInMember(request);
  if (!member) return new Response(null, { status: 401 });
  const form = await request.formData();
  const userCode = String(form.get('user_code'));
  const result =
    form.get('decision') === 'approve'
      ? await issuer.approveDeviceCode(userCode, member)
      : await issuer.denyDeviceCode(userCode, member);
  return Response.json({ result });
}
```

## Hosted connector probes

These independent probes exercise a public deployment before you test a Claude or ChatGPT connector. Set `MCP_PUBLIC_ORIGIN` to the canonical HTTPS origin, `MCP_RESOURCE_PATH` to the absolute MCP mount path, and `MCP_READ_SCOPE` and `MCP_WRITE_SCOPE` to the deployment's scope names. For the OAuth probe, set `MCP_IDENTITY_ORIGIN` to the expected browser identity provider origin. Run the commands from `packages/mcp`.

```bash
bun run test:deployed-smoke -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE"
bun run test:connector:inspector -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE"
bun run test:deployed-oauth -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE" --identity-origin "$MCP_IDENTITY_ORIGIN"
```

The smoke probe checks public DNS, TLS, discovery, audience, scopes, and the unauthenticated challenge. Inspector runs the pinned Inspector CLI without stored authorization and prints its interactive continuation. The OAuth probe dynamically registers a public client, checks an invalid grant and the redirect to the expected identity provider, then listens on loopback while the operator signs in and approves consent. It exchanges the code, initializes MCP, and revokes the token without printing it. Each invocation creates a persistent registered client. Pass `--prepare-only` to stop before interactive sign-in, then rerun without that flag to complete it. Use a test identity and confirm the selected consent subject before approving.

For hosted Claude and ChatGPT acceptance, sign in, call the tools, test permission changes, and revoke access in each real client against each deployed resource.

## Expired OAuth records

Call `await store.purgeExpired({ maximumEntries, cursor })` from the host's cleanup lifecycle, omitting `cursor` on the first page. It returns `{ scanned, deleted, cursor? }`; continue with the returned cursor until it is absent, then begin the next sweep without one. `maximumEntries` bounds primary records examined, including live records and retained replay evidence. `deleted` counts actual storage entries, including a device request's matching user-code pointer, and may therefore exceed `scanned`. A final full page may return a cursor whose next page is empty.

Cleanup removes expired consents, authorization codes, access tokens, device requests and unspent refresh records. Spent refresh records remain while their grant is active—even after their own expiration—because replay must still revoke the live family. Expired spent records can be removed once that grant is absent or inactive. Clients and grant records, including revocation tombstones, are retained: they do not have an expiration horizon. Cleanup compares exact record bytes and related grant or device-pointer state before deletion, so concurrent rotation and replacement win over stale scans. Inserts behind a continuation are visited by the next complete sweep. Storage failures propagate; the host must report them and stop its scheduler before disposing storage. Cleanup owns no timers or connections.
