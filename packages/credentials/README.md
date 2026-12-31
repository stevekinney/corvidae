# Credentials

`@lostgradient/credentials/api-keys` issues machine credentials against application-owned service-account and management policies. Supply storage with atomic conditional batches and current primary reads shared by every host. `authorizeManagement` receives the actor, action, workspace, subject, and requested scopes; it must check current management and delegation authority. `resolveAuthority` returns the service account's current workspace, subject, and scopes, or `null` when membership is no longer active.

`issue` and `rotate` return a secret once. Store that secret in the caller's secret store; use the returned public ID for later rotation or revocation. `list` returns metadata without the secret or verifier. Rotation accepts an absolute `retiresAt` time in milliseconds, allowing both credentials until that instant. Authentication checks the committed record and current service authority on every request, intersecting the credential's scopes with current authority.

Each successful `verify`, including one made through `withSession`, records when the key was last used, writing at most once a minute per key. `list` returns it as `lastUsedAt`, in epoch milliseconds by the `now` clock. The property is absent for a key that has never been used, including keys issued before this field existed, which are not rewritten. A rotated replacement starts without it. The value lives under its own storage key, `api-keys:last-use:<id>`, so recording a use never changes the key record that `revoke` and `rotate` condition on. Recording is best effort: a failed write does not change what `verify` returns. `verify` does wait for the write it starts, so a slow storage write delays that call. While such a write is pending, or after it throws, the same service instance does not start another for that key for a minute.

`withSession` composes the verifier with an application session authenticator. An explicit `X-API-Key` is authoritative: an invalid key, an empty key, or a simultaneous `Authorization` header returns a 401 without consulting the session. Configure an OAuth-only MCP route separately and do not forward API keys as ambient credentials on nested requests.

`@lostgradient/credentials/browser-sign-in` provides a server-only Fetch service for OpenID Connect sign-in. Supply an HTTPS public origin, an application-specific cookie name and workspace, an OIDC registration, shared storage with atomic conditional batches, and application-owned account and membership resolvers. The storage must provide current reads and atomic conditional writes across every host that uses it. Use a separate storage and cookie namespace for each application.

The package runs on Cloudflare Workers with `nodejs_compat`. A Worker must supply a Web-standard Fetch runtime, Web Crypto, and a storage implementation with current reads and atomic conditional batches; bind those application-owned dependencies when constructing the services.

`oidc` defers discovery until the first sign-in request. Hosts that route outbound requests through an injected Fetch implementation can pass it as `fetch` to `oidc`.

```ts
import { createBrowserSignIn, oidc } from '@lostgradient/credentials/browser-sign-in';

declare const publicOrigin: string;
declare const storage: Parameters<typeof createBrowserSignIn>[0]['storage'];
declare const workspaceId: string;
declare const accounts: {
  forExternalIdentity(identity: { issuer: string; subject: string }): Promise<string | null>;
  currentMembership(identity: {
    subjectId: string;
    workspaceId: string;
  }): Promise<{ workspaceId: string } | null>;
};
declare const issuer: string;
declare const clientId: string;
declare const clientSecret: string;

const browser = createBrowserSignIn({
  publicOrigin,
  storage,
  cookieName: 'my_app_session',
  workspaceId,
  provider: oidc({ issuer, clientId, clientSecret }),
  resolveAccount: accounts.forExternalIdentity,
  resolveMembership: accounts.currentMembership,
});
```

To sign in with GitHub, pass `github` as the provider. A GitHub OAuth app issues no ID token, so `github` skips OpenID Connect discovery and identifies the account from the numeric user ID that `GET https://api.github.com/user` returns. It never stores an email address, login, or token, and by default it requests no scope and reads no address. It uses S256 PKCE and fixed `github.com` endpoints; GitHub Enterprise Server is not supported. Register the OAuth app's authorization callback URL as `<publicOrigin>/auth/callback`; the service keeps that path even when it is mounted under a prefix. Pass the optional `fetch` to route GitHub requests through an injected Fetch implementation.

```ts
import { createBrowserSignIn, github } from '@lostgradient/credentials/browser-sign-in';

declare const publicOrigin: string;
declare const storage: Parameters<typeof createBrowserSignIn>[0]['storage'];
declare const workspaceId: string;
declare const accounts: {
  forExternalIdentity(identity: { issuer: string; subject: string }): Promise<string | null>;
  currentMembership(identity: {
    subjectId: string;
    workspaceId: string;
  }): Promise<{ workspaceId: string } | null>;
};
declare const clientId: string;
declare const clientSecret: string;

const browser = createBrowserSignIn({
  publicOrigin,
  storage,
  cookieName: 'my_app_session',
  workspaceId,
  provider: github({ clientId, clientSecret }),
  // The identity is { issuer: 'https://github.com', subject: '<numeric user ID>' }.
  resolveAccount: ({ issuer, subject }) => accounts.forExternalIdentity({ issuer, subject }),
  resolveMembership: accounts.currentMembership,
});
```

The GitHub identity is the numeric user ID with the issuer `https://github.com`, because a login can be renamed and reused. The callback is checked against another value, `https://github.com/login/oauth`, the issuer GitHub sends there. Check organization or team membership in `resolveMembership`. Every GitHub failure ends in the same generic 400 response, except one while reading the address below.

To get the person's email address, pass `email: true` to `github`. GitHub's consent screen then also asks for read-only access to the person's email addresses (the `user:email` scope), and `resolveAccount` receives a second argument, `{ email }`:

- `{ status: 'verified', address }`: the primary address, which GitHub has verified.
- `{ status: 'none' }`: the person has no such address, or did not grant the scope.
- `{ status: 'unreadable' }`: GitHub could not be read within five seconds, or answered something else. Keep the address you already have.

None of them stops the sign-in. Use the address only to reach the person. It can change hands, so never look an account up by it.

A verified identity can still be refused: `resolveAccount` returns `null`, or `resolveMembership` finds no membership. By default that ends in the generic 400 `Invalid sign-in`. Pass `onRefused(request, reason)` to answer with your own page instead, such as a 403 that says the account is not invited. `reason` is `'account'` or `'membership'`, and the function returns a `Response` or a promise of one. The service still clears the transaction cookie on that response and creates no session. Every other failure, such as a bad state, a missing cookie, a replayed or expired attempt, or a token error, keeps the generic 400 and never calls `onRefused`.

```ts
import { createBrowserSignIn } from '@lostgradient/credentials/browser-sign-in';

declare const options: Parameters<typeof createBrowserSignIn>[0];

const browser = createBrowserSignIn({
  ...options,
  onRefused: (_request, reason) =>
    new Response(`Not invited (${reason})`, {
      status: 403,
      headers: { 'content-type': 'text/plain' },
    }),
});
```

Route `/auth/*` requests to `browser.fetch`. A protected page can call `browser.currentSession(request)` and redirect a signed-out navigation with `browser.startSignIn(request)`. Resolve membership on every request and return only safe display data to the page. The application owns the identity mapping and must use both issuer and subject; equal email addresses do not establish account ownership.

For a hosted MCP issuer, create its `OAuthStore` with the same `storage` object supplied to `createBrowserSignIn`, then pass `browser.oauthIdentity(oauthStore, principalForGrant)` as `hostedOAuth`'s `identity`. The composition checks that the issuer uses that store before serving requests. Every application instance may open its own connection to the same atomic storage namespace, but each instance must pass its own shared storage object to both services. An approval, in a browser or for a device code, writes the grant inactive, looks the session up again through `identity.stillSignedIn`, and only then lets the code be redeemed. A session that ended before that look approves nothing; one that ends after it leaves the connector grant active. With `@lostgradient/credentials/sessions`, `identity.session` is `(request) => sessions.issuerSession(request)`, which never renews. The identity and its session proof are server-only and must not be returned to a browser or logged.

By default every session's tenant is the configured `workspaceId`. When the tenant belongs to the signed-in account instead, such as one tenant per owner, pass `tenantFor` as the third argument. It receives the account that `resolveAccount` returned and returns that session's tenant, as a string or a promise of one. `principalForGrant` receives the same tenant, and its return type reaches the issuer unchanged, so a caller's `principal` needs no cast.

```ts
import { createBrowserSignIn } from '@lostgradient/credentials/browser-sign-in';

declare const browser: ReturnType<typeof createBrowserSignIn>;
declare const oauthStore: Parameters<typeof browser.oauthIdentity>[0];
declare const tenants: { forAccount(account: string): Promise<string> };

const identity = browser.oauthIdentity(
  oauthStore,
  async ({ subject, tenant }) => ({ delegableScopes: ['read'], subject, tenant }),
  { tenantFor: (account) => tenants.forAccount(account) },
);
```

For a cookie-authenticated write, call `browser.validWrite(request)` before changing state. It requires the configured origin and the `x-csrf-token` header returned by `currentSession`. Submit sign-out as `POST /auth/sign-out` with the same proof. The service revokes the session in shared storage and clears the cookie. Session credentials and upstream tokens do not belong in page data or diagnostics.

## Sessions

`@lostgradient/credentials/sessions` is one session service for every way of signing in. The application keeps sessions in its shared storage or in one Durable Object for each person. The cookie, the stored record and the Durable Object calls below survive deployments, so a change to any of them needs a new version and a reader for the old one.

```ts
import { createSessions, storageSessions } from '@lostgradient/credentials/sessions';

declare const publicOrigin: string;
declare const storage: Parameters<typeof storageSessions>[0];
declare function closeConnections(personId: string, sessionIds: string[]): void;

const sessions = createSessions({
  publicOrigin,
  cookieName: 'my_app',
  store: storageSessions(storage),
  onSessionsEnded: ({ personId, sessionIds }) => closeConnections(personId, sessionIds),
});

export async function signedIn(personId: string): Promise<Response> {
  const { setCookie } = await sessions.start(personId, 'passkey', { label: 'Laptop' });
  return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': setCookie } });
}
```

In a Worker with Durable Objects, the application's class adds one method and the alarm, and the service takes a function that finds a person's object. The types come from `@cloudflare/workers-types`, or from the ones `wrangler types` generates.

To prove the person again before something sensitive, check `requireRecent(session)`, which defaults to ten minutes, run the sign-in again, and pass the person it proved to `proveAgain`. It returns `null`, changing nothing, when the request's session belongs to someone else.

```ts
import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import {
  createSessions,
  durableObjectSessions,
  sessionObject,
  type SessionObjectCall,
} from '@lostgradient/credentials/sessions';
import { DurableObject } from 'cloudflare:workers';

export class PersonSessions extends DurableObject {
  #sessions = sessionObject(this.ctx.storage);

  sessions(call: SessionObjectCall) {
    return this.#sessions.call(call);
  }

  override async alarm() {
    await this.#sessions.alarm();
  }
}

declare const publicOrigin: string;
declare const namespace: DurableObjectNamespace<PersonSessions>;

const sessions = createSessions({
  publicOrigin,
  cookieName: 'my_app',
  store: durableObjectSessions((personId) => namespace.get(namespace.idFromName(personId))),
});
```

### The cookie

The public origin alone decides it. For an `https:` origin it is `__Host-<name>` with `Path=/; HttpOnly; SameSite=Lax; Secure`. For an `http:` origin on `localhost`, `127.0.0.1` or `[::1]` it is `<name>` without `Secure`, because WebKit drops a `__Host-` cookie there. Any other origin throws. Browsers share `localhost` cookies across ports, so choose a name of your own. `originCookie(publicOrigin, name)` applies the same rule to any other cookie.

The value is `<person>.<session id>.<secret>`: the person's id as base64url of its UTF-8, 16 random bytes and 32 random bytes, each as base64url. The stores keep only the SHA-256 of the secret, taken over its 43 ASCII characters and not over the 32 bytes they encode: the secret `A` repeated 43 times hashes to `0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a`. A person's id is any non-empty, well-formed string of at most 256 bytes of UTF-8.

### The stored session

One record for each session, under its person and id, which never change while it lives:

| Field          | Meaning                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `version`      | `1`. A reader treats any other version as no session.                     |
| `revision`     | Rises with each replacement. A replacement names the one it follows.      |
| `id`           | The session's id. It is not secret.                                       |
| `personId`     | The application's id for the person.                                      |
| `secretHash`   | SHA-256 of the cookie secret's characters, in hexadecimal.                |
| `proofs`       | Exactly one `{ method, at, provider? }`. `provider` is an issuer address. |
| `createdAt`    | When it started, in epoch milliseconds, as are the next two.              |
| `lastActiveAt` | When it was last renewed or proven.                                       |
| `expiresAt`    | When it ends unless renewed.                                              |
| `label`        | The device, or an empty string.                                           |
| `place`        | Optional.                                                                 |
| `workspaceId`  | Only when the application gives one.                                      |

Both stores keep each record under `sessions:<cookie name>:<person>:<session id>`, where `<person>` is the person's id as base64url. `storageSessions(storage)` writes it as UTF-8 JSON, and refuses, when it is created, a storage that lacks `conditionalBatch`, atomic batches, linearizable read-after-write or snapshot scans. The object half stores the record object itself with `ctx.storage.put`. The rest of the class must leave `sessions:` keys alone. It works in SQLite-backed and key-value classes.

### The Durable Object calls

`durableObjectSessions` calls one RPC method, `sessions(call)`. Each call carries `version: 1` and a `type` of `create`, `read`, `list`, `replace` or `remove`, and runs in one storage transaction. A reply carries the version of its call, and the object refuses a version it does not know. So release the code that reads a new record or call version before the code that writes or sends it.

A row this release cannot read, such as one a later version wrote, is nobody's session and is not listed. `end`, `endOthers`, `endAll` and `signOut` still remove it, so that no later release honors a session the person ended; `signOut` cannot check its secret, so the person and id in the cookie are enough. A purge and the alarm leave it, because its expiry cannot be read.

A Durable Object has one alarm. The object half sets it to the next expiry unless an earlier one is set, and its `alarm()` returns the next expiry or `null`. A class that uses the alarm for its own work calls both, then moves the alarm only when its own time is earlier than the one set. It never clears or overwrites the alarm from the returned value, because `null` can come back although a session started meanwhile has set one.

### Lifetimes and renewal

A session ends 30 days after its last renewal and 90 days after it started. An application may shorten both, or set `renew: false`, after which a lookup writes nothing and the idle lifetime counts from the start. A lookup renews once a sixtieth of the idle lifetime, or an hour if that is shorter, has passed since the last renewal. A session can therefore end that much sooner than the idle lifetime after its last use: up to an hour under 30 days, and up to 30 seconds under a 30-minute limit. When it renews, it returns the `Set-Cookie` value to send. A renewal response that reaches the browser after a later proof's response puts the old cookie back, and the person signs in again. Proving again does not move the 90-day limit.

An expired session is refused and not listed. Its row stays until `sessions.purge()`, for a storage store, or the object's alarm. An object sets its alarm before it stores a session, and stores nothing if it cannot.

### Ending sessions

`end`, `endOthers`, `endAll` and `signOut` read the person's sessions and then remove the records, so the next lookup refuses them. A renewal or proof in progress cannot bring one back. A session whose `start` had not resolved when `endAll` began may survive it. `onSessionsEnded` is told afterwards, and also after a purge removes expired sessions; give `sessionObject` the same listener for the alarm. Its failure goes to `reportError` and undoes nothing. An ending or a purge that fails part way rejects after telling the listener what it removed, and running it again finishes the rest. After a lost reply it can name a session that is still live, so a listener should only close connections, which may reconnect.

The listener hears of each removed session exactly once when a single storage call fails. Three cases fall outside that:

- When a removal fails and reading the store back fails too, what was removed cannot be known. The listener is told every session the removal selected, or the one a purge was deleting, so it can name a live session and name it again on the retry. It does not miss one.
- A session created after an ending reads the person's sessions and before it removes them is removed with the rest. If that removal then rejects, the listener is never told of this one session.
- A removal reports a failure, the check that follows still finds the session, and the removal lands later. The call rejects, and the listener is never told of this session, because running the ending again no longer finds it.

[What concurrent calls do](./session-concurrency.md) lists every pair.

### Writes from a browser

`isSameOriginWrite(request, publicOrigin)` is for hosts that are not Velveteen. It is `true` when `Sec-Fetch-Site` is `same-origin`; without that header, when `Origin` equals the public origin; without either, only when the request has no `Cookie` header.

## SQL on D1 and Postgres

`@lostgradient/credentials/sql` runs a list of SQL statements as one unit, on Cloudflare D1 or on Postgres. Either every statement is kept or none is. There are no reads in between, because D1 has no way to do that, so a condition goes into the list as a `guard`. When its condition isn't true, `batch` throws `BatchRefused`. Any other failure is the database's own error.

On Cloudflare, `d1Database` takes the D1 binding. This example spends a code once, however many requests try it at the same moment:

```ts
import type { D1Database } from '@cloudflare/workers-types';
import { BatchRefused, guard, migrate, type SqlMigration } from '@lostgradient/credentials/sql';
import { d1Database } from '@lostgradient/credentials/sql/d1';

const migrations: SqlMigration[] = [
  {
    id: 'vouchers-001',
    statements: [
      { sql: 'CREATE TABLE vouchers (code text PRIMARY KEY, used_at integer)', parameters: [] },
    ],
  },
];

// Once for each start of the Worker, not on every request.
let migrated = false;

export async function useVoucher(binding: D1Database, code: string): Promise<boolean> {
  const database = d1Database(binding);
  if (!migrated) {
    await migrate(database, migrations);
    migrated = true;
  }
  try {
    await database.batch([
      guard(database.dialect, {
        sql: 'EXISTS (SELECT 1 FROM vouchers WHERE code = ? AND used_at IS NULL)',
        parameters: [code],
      }),
      { sql: 'UPDATE vouchers SET used_at = ? WHERE code = ?', parameters: [Date.now(), code] },
    ]);
    return true;
  } catch (error) {
    if (error instanceof BatchRefused) return false;
    throw error;
  }
}
```

On Postgres, `postgresDatabase` takes a `pg` pool, or the `Pool` of `@neondatabase/serverless`. The application installs the driver and ends the pool. The statements use Postgres's own SQL:

```ts
import { migrate } from '@lostgradient/credentials/sql';
import { postgresDatabase } from '@lostgradient/credentials/sql/postgres';
import { Pool } from 'pg';

declare const connectionString: string;

const database = postgresDatabase(new Pool({ connectionString }));
await migrate(database, [
  {
    id: 'vouchers-001',
    statements: [
      { sql: 'CREATE TABLE vouchers (code text PRIMARY KEY, used_at bigint)', parameters: [] },
    ],
  },
]);

const [added] = await database.batch([
  { sql: 'INSERT INTO vouchers (code) VALUES ($1) RETURNING code', parameters: ['welcome'] },
]);
console.log(added?.changedRows, added?.rows);
```

- **Statements**: each holds one command, and a parameter is a string, a finite number or null. Leave out `BEGIN`, `COMMIT` and `ROLLBACK`. On Postgres, use `SET LOCAL` instead of `SET`, which would outlast the batch, and don't set an isolation level.
- **Guards**: a condition is trusted SQL, so a name or value from a caller never goes into its `sql`; pass values as parameters. A guard protects against other batches of this package, not against the application's own transactions at a lower isolation level.
- **Results**: `batch` returns `{ rows, changedRows }` for each statement. A Postgres `bigint` comes back as a number, and one too large for a number fails the batch, so select it as text. Store a time as whole milliseconds, in an `integer` column on D1 and a `bigint` column on Postgres. A boolean reads back as `true` on Postgres and `1` on D1, so use integers for flags.
- **Counts**: on D1 `changedRows` is D1's own count, which includes rows changed by triggers and foreign keys. On Postgres it is the count of the statement's own `INSERT`, `UPDATE`, `DELETE` or `MERGE`.
- **Races**: on Postgres a batch is one serializable transaction. When Postgres rolls it back for a concurrent one, a deadlock included, it runs again up to three times, each after a short random wait, so the loser meets its guard. After the last rerun the caller gets Postgres's `40001` or `40P01`: nothing was kept, and trying again is safe.
- **Lost connections**: a batch whose connection is lost is never run again. A connection lost during the commit, or a client timeout during it, can report a failure although the batch was applied.
- **Migrations**: `migrate` creates `credentials_migrations`, its record, and `credentials_guard`, which stays empty. Each migration is applied once and atomically, even when several processes start together. Its `id` starts with its module's name, and a released migration never changes.

## Outbound provider credentials

`@lostgradient/credentials/outbound` holds the secrets a trusted provider adapter uses to call a provider for an owner. It is separate from `api-keys`, which issues keys to callers. Call `createOutboundCredentials` with a conditional `store`, a `resolveGrant` authority, and the adapter's `refresh`.

- `store`: `read(key)` returns the value and an opaque revision, and `write(key, value, expectedRevision)` is compare-and-set. This is the `read` and `write` shape of the chatgpt-sign-in `CredentialStore`.
- `resolveGrant(scope)`: returns the current grant, or `null`. The package calls it before reading a record and again as the last await before each provider-facing action, so a removed grant or another scope means zero provider calls. A throwing authority denies.
- `refresh(current, scope)`: renews material. Throw `ReauthorizeRequired` when the provider says the authorization is gone; any other throw becomes `provider-rejected`.

A scope names `ownerId`, `workspaceId`, `provider` and `connectionId`; each is compared exactly and there is no fallback to another connection. `withCredential(scope, use)` hands the secret only to `refresh` and `use`, and returns `{ ok: true, value }` or `{ ok: false, code, retryable }`. The codes are `not-found`, `forbidden`, `revoked`, `expired-reauthorize`, `provider-rejected`, `store-unavailable` and `conflict-lost`; only `store-unavailable` and `conflict-lost` are retryable. A failure carries no `cause`, message or secret. A record the package cannot parse reads as `not-found`.

Renewal is a conditional write. When two clients renew one revision, the first write wins and the other adopts the winner's material if it is still fresh, otherwise returns `conflict-lost`. Overlapping calls on one instance for the same connection and revision share one `refresh`. Before each provider-facing action (`refresh`, the renewal write and `use`), the package re-reads the record, stopping with `revoked` on a tombstone and retrying or returning `conflict-lost` when the revision moved, then checks the grant and stops with `forbidden`, then starts the action with no other await between; a revoke that commits during that final grant check is linearized after the dispatch. `revoke(scope)` checks the grant, then writes a tombstone at a new revision, so a restart reads `revoked` and a write conditioned on an older revision fails. `save(scope, material)` stores material for a connection and never writes over a tombstone: a revoked connection returns `revoked`, so authorize again under a new `connectionId`. Malformed material passed to `save` returns `not-found`. `status(scope)` returns the state, revision and expiry with no secret.

A host that cannot resolve a credential itself passes an opaque connection reference (the `connectionId`) and, if it caches one, the revision from `status`. It never passes the secret.

```ts
import {
  createOutboundCredentials,
  type OutboundCredentialStore,
} from '@lostgradient/credentials/outbound';

declare const store: OutboundCredentialStore;
declare const grants: {
  current(scope: {
    ownerId: string;
    workspaceId: string;
    provider: string;
    connectionId: string;
  }): Promise<{
    ownerId: string;
    workspaceId: string;
    provider: string;
    connectionId: string;
  } | null>;
};
declare function renewWithProvider(current: {
  secret: string;
  refreshSecret?: string;
  expiresAt?: number;
}): Promise<{ secret: string; refreshSecret?: string; expiresAt?: number }>;

const outbound = createOutboundCredentials({
  store,
  resolveGrant: (scope) => grants.current(scope),
  refresh: (current) => renewWithProvider(current),
});

const result = await outbound.withCredential(
  { ownerId: 'owner', workspaceId: 'workspace', provider: 'example', connectionId: 'connection' },
  async (secret) =>
    fetch('https://provider.example/v1/me', {
      headers: { authorization: `Bearer ${secret}` },
    }),
);
```
