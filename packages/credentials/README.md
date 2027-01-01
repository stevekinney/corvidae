# Credentials

`@lostgradient/credentials/api-keys` issues machine credentials against application-owned service-account and management policies. Supply storage with atomic conditional batches and current primary reads shared by every host. `authorizeManagement` receives the actor, action, workspace, subject, and requested scopes; it must check current management and delegation authority. `resolveAuthority` returns the service account's current workspace, subject, and scopes, or `null` when membership is no longer active.

`issue` and `rotate` return a secret once. Store that secret in the caller's secret store; use the returned public ID for later rotation or revocation. `list` returns metadata without the secret or verifier. Rotation accepts an absolute `retiresAt` time in milliseconds, allowing both credentials until that instant. Authentication checks the committed record and current service authority on every request, intersecting the credential's scopes with current authority.

`find` returns one key of a service account by its ID, with the metadata `list` shows for it, or `null`. It asks `authorizeManagement` for the same `list` action and reads only that key, so its cost doesn't grow with the number of keys. Another subject's key, another workspace's key, and an ID that was never issued are all `null`. Like `revoke` and `rotate`, it goes by the key's own record, not by the index `list` scans. `list` reads records and last uses in blocks where the storage has a bulk read (`getMany`), and one at a time elsewhere.

Each successful `verify`, including one made through `withSession`, records when the key was last used, writing at most once a minute per key. `list` returns it as `lastUsedAt`, in epoch milliseconds by the `now` clock. The property is absent for a key that has never been used, including keys issued before this field existed, which are not rewritten. A rotated replacement starts without it. The value lives under its own storage key, `api-keys:last-use:<id>`, so recording a use never changes the key record that `revoke` and `rotate` condition on. Recording is best effort: a failed write does not change what `verify` returns. `verify` does wait for the write it starts, so a slow storage write delays that call. While such a write is pending, or after it throws, the same service instance does not start another for that key for a minute.

`withSession` composes the verifier with an application session authenticator. An explicit `X-API-Key` is authoritative: an invalid key, an empty key, or a simultaneous `Authorization` header returns a 401 without consulting the session. Configure an OAuth-only MCP route separately and do not forward API keys as ambient credentials on nested requests.

`@lostgradient/credentials/browser-sign-in` provides a server-only Fetch service for signing people in with a provider. Supply an HTTPS public origin, an application-specific cookie name and workspace, a provider from `@lostgradient/credentials/providers`, shared storage with atomic conditional batches, and application-owned account and membership resolvers. The storage must provide current reads and atomic conditional writes across every host that uses it. Use a separate storage and cookie namespace for each application.

The package runs on Cloudflare Workers with `nodejs_compat`. A Worker must supply a Web-standard Fetch runtime, Web Crypto, and a storage implementation with current reads and atomic conditional batches; bind those application-owned dependencies when constructing the services.

`@lostgradient/credentials/providers` makes the providers:

- `google`: Google, with the scopes `openid email`. The account is the ID token's `sub`, under the issuer `GOOGLE_ISSUER`, which is `https://accounts.google.com`. A token that names the issuer any other way is refused.
- `github`: a GitHub OAuth app. The account is the numeric user ID, under the issuer `GITHUB_ISSUER`, which is `https://github.com`.
- `oidc`: any other OpenID Connect service, by its issuer's address. It asks for the scope `openid`.
- `oauth2`: a service that speaks OAuth 2 without an ID token. You write the function that reads the account's ID.

Each takes an optional `label`, the name for a button, and `fetch`, for hosts that route outbound requests through a Fetch implementation of their own. `oauth2` requires the `label`. Every provider uses S256 PKCE, and `google` and `oidc` also check a nonce and the ID token's signature. `google` and `oidc` discover the service at the first sign-in. Addresses, the endpoints a discovery document names included, must be `https:`, or `http:` on `localhost`, `127.0.0.1` or `[::1]`. Register `<publicOrigin>/auth/callback` at the provider as the callback address.

```ts
import { createBrowserSignIn } from '@lostgradient/credentials/browser-sign-in';
import { google } from '@lostgradient/credentials/providers';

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
  provider: google({ clientId, clientSecret }),
  // The identity is { issuer: 'https://accounts.google.com', subject: '<the token's sub>' }.
  resolveAccount: accounts.forExternalIdentity,
  resolveMembership: accounts.currentMembership,
});
```

For another OpenID Connect service, pass its issuer's address, not the address of its discovery document:

```ts
import { oidc } from '@lostgradient/credentials/providers';

declare const clientId: string;
declare const clientSecret: string;

const provider = oidc({
  issuer: 'https://identity.example.com',
  clientId,
  clientSecret,
  label: 'Work account',
});
```

The issuer the service's discovery document names must have the same origin as the one you pass. Microsoft's older issuers on `sts.windows.net` are refused, so pass a `https://login.microsoftonline.com/<tenant>/v2.0` issuer.

A provider proves an `Identity`, `{ provider, accountId, email?, emailVerified }`. `provider` is the issuer's address, and `createBrowserSignIn` passes it and `accountId` to `resolveAccount` as `issuer` and `subject`. The address is for reaching the person and never identifies them, and `createBrowserSignIn` doesn't use it. It is there only when the provider is trusted for it and the ID token's `email_verified` is exactly `true`. `google` is trusted. `oidc` is with `trustEmail: true`, which also asks for the scope `email`. `github` and `oauth2` never give an identity an address. `normalizeEmail` puts an address in the form an identity has: trimmed and lower-cased, with dots and plus tags kept, or `null` for a text that is no address of at most 254 characters. Only ASCII letters are lower-cased, so `É` and `é` stay different letters, and white space outside ASCII gives `null`.

To sign in with GitHub, pass `github` as the provider. A GitHub OAuth app issues no ID token, so `github` skips OpenID Connect discovery and identifies the account from the numeric user ID that `GET https://api.github.com/user` returns. It never stores an email address, login, or token, and by default it requests no scope and reads no address. It uses S256 PKCE and fixed `github.com` endpoints; GitHub Enterprise Server is not supported. Register the OAuth app's authorization callback URL as `<publicOrigin>/auth/callback`; the service keeps that path even when it is mounted under a prefix. Pass the optional `fetch` to route GitHub requests through an injected Fetch implementation.

```ts
import { createBrowserSignIn } from '@lostgradient/credentials/browser-sign-in';
import { github } from '@lostgradient/credentials/providers';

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

With GitHub, `resolveAccount` also receives a second argument at every sign-in, a `GithubContact`. Its `login` is the account's current username, so you can show who is signed in without asking GitHub again. A login can be changed and then taken by somebody else, so it is for display and never for matching an account. A `login` that GitHub leaves out, or that isn't a non-empty string of at most 255 characters, is not there, and the sign-in goes on. The package stores none of this argument, so keep what you want to show. Other providers pass no second argument. The argument, `contact`, is there on every GitHub sign-in but `contact.email` only when asked for, so code that typed it as `{ email: GithubEmail }` should type it as `GithubContact` and check `email` before reading it.

To get the person's email address, pass `email: true` to `github`. GitHub's consent screen then also asks for read-only access to the person's email addresses (the `user:email` scope), and the second argument also holds `email`:

- `{ status: 'verified', address }`: the primary address, which GitHub has verified.
- `{ status: 'none' }`: the person has no such address, or did not grant the scope.
- `{ status: 'unreadable' }`: GitHub could not be read within five seconds, or answered something else. Keep the address you already have.

None of them stops the sign-in. Use the address only to reach the person. It can change hands, so never look an account up by it.

For a service without an ID token, `oauth2` takes its two endpoints and an `accountId` function that reads the account's ID with the access token. The `fetch` it receives is the provider's own, or the global one. It doesn't follow redirects unless you set `redirect`. Return an ID the service never changes and never gives to another person, not a username or an address. The sign-in is refused when the function throws or returns anything but a well-formed string of 1 to 255 characters that isn't all white space. The ID is stored exactly as you return it. `issuer` is stored with every account, so never change it. Set `callbackIssuer` when the service sends another value as `iss` in the callback. This signs people in with Facebook:

```ts
import { oauth2 } from '@lostgradient/credentials/providers';

declare const clientId: string;
declare const clientSecret: string;

const facebook = oauth2({
  issuer: 'https://www.facebook.com',
  authorizationEndpoint: 'https://www.facebook.com/dialog/oauth',
  tokenEndpoint: 'https://graph.facebook.com/oauth/access_token',
  clientId,
  clientSecret,
  label: 'Facebook',
  accountId: async ({ accessToken, fetch }) => {
    const response = await fetch('https://graph.facebook.com/me?fields=id', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error(`Facebook answered ${response.status}`);
    const { id } = (await response.json()) as { id: string };
    return id;
  },
});
```

The token request sends the client secret in its body. Some services, such as Spotify and X, take it only in an `Authorization` header. Set `clientAuthentication: 'basic'` for those:

```ts
import { oauth2 } from '@lostgradient/credentials/providers';

declare const clientId: string;
declare const clientSecret: string;

const spotify = oauth2({
  issuer: 'https://accounts.spotify.com',
  authorizationEndpoint: 'https://accounts.spotify.com/authorize',
  tokenEndpoint: 'https://accounts.spotify.com/api/token',
  clientId,
  clientSecret,
  clientAuthentication: 'basic',
  label: 'Spotify',
  accountId: async ({ accessToken, fetch }) => {
    const response = await fetch('https://api.spotify.com/v1/me', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error(`Spotify answered ${response.status}`);
    const { id } = (await response.json()) as { id: string };
    return id;
  },
});
```

A sign-in service of your own can sign people in through Google or GitHub for several applications. By default its accounts are its own, whatever its ID tokens say about where a person came from. With `upstream`, the identity holds the original issuer and account ID instead, so an application that later registers at Google itself finds the same accounts:

```ts
import { GITHUB_ISSUER, GOOGLE_ISSUER, oidc } from '@lostgradient/credentials/providers';

declare const clientId: string;
declare const clientSecret: string;

const shared = oidc({
  issuer: 'https://sign-in.example.com',
  clientId,
  clientSecret,
  upstream: {
    issuers: [GOOGLE_ISSUER, GITHUB_ISSUER],
    // The names of the claims are your service's own.
    read: (claims) => ({
      issuer: claims['original_issuer'],
      accountId: claims['original_account_id'],
    }),
  },
});
```

List only the issuers the service may speak for. They are compared exactly, and a sign-in that names any other, or no usable account ID, is refused. Set `upstream` before the first sign-in: it changes the identity of every account, so an account stored without it isn't found with it. It works for Google and GitHub, whose account IDs are the same for every application. It doesn't work for Microsoft and Facebook, which give each application its own ID for a person. `upstream` carries no address unless `trustEmail` is set too.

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

The public origin alone decides it. For an `https:` origin it is `__Host-<name>` with `Path=/; HttpOnly; SameSite=Lax; Secure`. For an `http:` origin on `localhost`, `127.0.0.1` or `[::1]` it is `<name>` without `Secure`, because WebKit drops a `__Host-` cookie there. Any other origin throws. Browsers share `localhost` cookies across ports, so choose a name of your own. `originCookie(publicOrigin, name)` applies the same rule to any other cookie. In a request, only a space or a tab around a cookie is ignored; every other character belongs to its name or its value.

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

## Passkeys and codes

`@lostgradient/credentials/passkeys` lets a person join with an invite code, sign in with a passkey, and get back in with a recovery code. It keeps its tables in the application's own database, on Cloudflare D1 or on Postgres, and uses the sessions above.

Install `@simplewebauthn/server` beside this package. It is an optional peer dependency, loaded on the first passkey request. A server that Bun bundles, `--compile` included, needs `splitting`. Without it, Bun runs parts of that library in the wrong order, and the first passkey request fails with "tsyringe requires a reflect polyfill".

On Cloudflare, one D1 database is enough for everything: these tables, the application's own and the shared storage.

```ts
import type { D1Database } from '@cloudflare/workers-types';
import {
  migrations,
  passkeys,
  startVerifiedSession,
  type PasskeyRoute,
} from '@lostgradient/credentials/passkeys';
import { createSessions, storageSessions } from '@lostgradient/credentials/sessions';
import { migrate, type SqlMigration } from '@lostgradient/credentials/sql';
import { d1Database } from '@lostgradient/credentials/sql/d1';
import { D1Storage, migrate as migrateStorage } from '@lostgradient/storage-d1';

const origin = 'https://app.example';
const mount = '/auth';

// The application's own table.
const members: SqlMigration = {
  id: 'members-001',
  statements: [
    { sql: 'CREATE TABLE members (id text PRIMARY KEY, deleted_at integer)', parameters: [] },
  ],
};

async function start(binding: D1Database) {
  await migrateStorage(binding);
  const storage = new D1Storage(binding);
  const database = d1Database(binding);
  await migrate(database, [...migrations('sqlite'), members]);
  const sessions = createSessions({
    publicOrigin: origin,
    cookieName: 'my_app',
    store: storageSessions(storage),
  });
  const startSession = startVerifiedSession(sessions);
  const service = passkeys({
    database,
    storage,
    sessions,
    origin,
    relyingParty: { id: 'app.example', name: 'My app' },
    passkeyName: ({ synced }) => (synced ? 'Synced passkey' : 'Security key'),
    onJoin: (personId) => [{ sql: 'INSERT INTO members (id) VALUES (?)', parameters: [personId] }],
    // Only a member who isn't deleted gets a session.
    async startSession(verified) {
      const [found] = await database.batch([
        { sql: 'SELECT deleted_at FROM members WHERE id = ?', parameters: [verified.personId] },
      ]);
      if (found?.rows[0]?.['deleted_at'] !== null) return { refused: 'refused' };
      return startSession(verified);
    },
  });
  return { database, sessions, service };
}

// Once for each start of the Worker, not on every request.
let started: ReturnType<typeof start> | undefined;
const application = (binding: D1Database) =>
  (started ??= start(binding).catch((error: unknown) => {
    started = undefined;
    throw error;
  }));

export async function handle(request: Request, binding: D1Database): Promise<Response> {
  const { handlers } = (await application(binding)).service;
  const { pathname } = new URL(request.url);
  const route = pathname.slice(mount.length);
  if (request.method !== 'POST' || !pathname.startsWith(mount) || !Object.hasOwn(handlers, route))
    return new Response('Not found', { status: 404 });
  // Limit requests here, before the handler: the package has no limiter.
  return handlers[route as PasskeyRoute](request);
}

// An invite for a week. Send its `code`, and keep its `id` to take it back with `revokeInvite`.
export async function invite(binding: D1Database): Promise<{ id: string; code: string }> {
  const { service } = await application(binding);
  return service.createInvite({ expiresAt: Date.now() + 7 * 86_400_000 });
}

// Deletes a member who may be sending requests right now. The order matters.
export async function deleteMember(binding: D1Database, personId: string): Promise<void> {
  const { database, sessions, service } = await application(binding);
  await database.batch([
    { sql: 'UPDATE members SET deleted_at = ? WHERE id = ?', parameters: [Date.now(), personId] },
  ]);
  await sessions.endAll(personId);
  await service.deleteAll(personId);
  await sessions.endAll(personId);
  await service.deleteAll(personId);
}
```

On Postgres the adapters, the dialect and the application's own SQL differ. The routes and `deleteMember` stay as above, with `$1` and `$2` for the parameters.

```ts
import { migrations, passkeys, startVerifiedSession } from '@lostgradient/credentials/passkeys';
import { createSessions, storageSessions } from '@lostgradient/credentials/sessions';
import { migrate } from '@lostgradient/credentials/sql';
import { postgresDatabase } from '@lostgradient/credentials/sql/postgres';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { Pool } from 'pg';

declare const connectionString: string;

const origin = 'https://app.example';
const database = postgresDatabase(new Pool({ connectionString }));
const storage = new PostgresStorage({ url: connectionString }); // It creates its own tables.
await migrate(database, [
  ...migrations('postgres'),
  {
    id: 'members-001',
    statements: [
      { sql: 'CREATE TABLE members (id text PRIMARY KEY, deleted_at bigint)', parameters: [] },
    ],
  },
]);

const sessions = createSessions({
  publicOrigin: origin,
  cookieName: 'my_app',
  store: storageSessions(storage),
});
const startSession = startVerifiedSession(sessions);
const service = passkeys({
  database,
  storage,
  sessions,
  origin,
  relyingParty: { id: 'app.example', name: 'My app' },
  passkeyName: ({ synced }) => (synced ? 'Synced passkey' : 'Security key'),
  onJoin: (personId) => [{ sql: 'INSERT INTO members (id) VALUES ($1)', parameters: [personId] }],
  // Only a member who isn't deleted gets a session.
  async startSession(verified) {
    const [found] = await database.batch([
      { sql: 'SELECT deleted_at FROM members WHERE id = $1', parameters: [verified.personId] },
    ]);
    if (found?.rows[0]?.['deleted_at'] !== null) return { refused: 'refused' };
    return startSession(verified);
  },
});

const { id, code } = await service.createInvite({ expiresAt: Date.now() + 7 * 86_400_000 });
console.log(`Send ${code}. To take it back: revokeInvite('${id}')`);
```

A passkey belongs to one domain. One made for a `relyingParty.id` never works for another, so choose the domain before anyone joins. The `id` is the origin's host or a parent domain of it. A page on any subdomain of the `id` can ask for the same passkeys, also when the `id` is the origin's own host. The service accepts only answers from `origin`, but give no subdomain to anyone you don't trust, and use a parent domain only when you control everything below it. The browser labels a passkey with `relyingParty.name` alone, so two accounts of one site look alike on one device.

### What the application does itself

- **Limits**: limit how often one address may try, before the handler, on every route. Count an IPv6 `/64` as one address.
- **Codes**: send an invite code privately, because whoever has it can join. Show a recovery code once, only to its person, and never log either.
- **Transport**: serve every page and route over HTTPS. Browsers offer passkeys only there, and on `localhost`.
- **Framing**: forbid other sites to frame the pages with these forms, with `Content-Security-Policy: frame-ancestors 'none'`.
- **Other sessions**: removing a passkey or using a recovery code leaves the person's other sessions signed in. Call `sessions.endOthers` when the person wants them ended, for example because a device was lost. It keeps the current session, so if that session's own cookie was copied, call `sessions.endAll` and let them sign in again. After a theft, the person also makes a new recovery code and looks through their passkeys for one they don't know.
- **A lost answer**: when the answer to a join never arrives, the person has joined but never saw their recovery code. Tell them to sign in with the new passkey and make a new code.
- **Kinds of authenticator**: `authenticator_id` is what the device says about itself, and nothing proves it. Use it for a name and never for a decision.
- **Shared storage**: two applications that share the storage and use the same person ids also share `ways-in:<person>`. Give each application a storage of its own.

### The routes

`handlers` holds a function for each address, which the application mounts where it likes. All take `POST`, and all answer 403 to a write from another site.

| Address | Takes | Answers with |
| --- | --- | --- |
| `/passkey/options`, `/passkey/verify` | JSON: `purpose`, then `credential` | A session, or a new proof for the present one when `purpose` is `confirm`. |
| `/passkey/join/options`, `/passkey/join/verify` | JSON: `inviteCode`, `credential` | A new person, their `recoveryCode` and a session. |
| `/passkey/add/options`, `/passkey/add/verify` | JSON: `credential` | Another passkey for the signed-in person. |
| `/passkeys/remove` | A form: `id`, `returnTo` | 303 to `returnTo`. |
| `/recovery` | A form: `code`, `returnTo` | A session and 303 to `returnTo`. |

A JSON route answers 200 with `status: 'ok'`, or 400 with `error`. A form route puts `error` in the query of `returnTo`, takes an old one out when it worked, and goes to `/` when `returnTo` isn't a path on this site. The errors:

- `invalid-code`: the invite or recovery code is unknown, used or revoked.
- `expired`: the invite expired, or the attempt took over five minutes, was already used, or began in another browser.
- `passkey-failed`: the passkey didn't verify, or was removed. On Postgres it also covers a database too busy to finish, so ask the person to try again or to choose another way.
- `wait`: another request is using the recovery code, or Postgres was too busy to finish. The code may still be good, so ask the person to try again in a minute, and never tell them that it is wrong. A code that was replaced while it was in use, or whose person was deleted, answers this once, too. The next try says `invalid-code`.
- `recent-sign-in-required`: adding, removing and making a recovery code need a sign-in in the last ten minutes. Send the person through `/passkey/verify` with the `purpose` `confirm`. An addition and a new recovery code answer this, too, when the session ended before they were done.
- `last-way-in`: nothing else would let the person in.
- `refused`: the request was malformed, or `startSession` refused.

`/passkeys/remove` takes the `id` that `listPasskeys` returns:

```ts
import type { Passkeys } from '@lostgradient/credentials/passkeys';
import type { Session } from '@lostgradient/credentials/sessions';

declare const service: Passkeys;
declare const session: Session; // From `sessions.lookup(request)`.

for (const { id, name, lastUsedAt } of await service.listPasskeys(session.personId))
  console.log(`${name}, last used ${lastUsedAt}: a form with the hidden field id=${id}`);
```

### Joining and getting back in

`createInvite` returns a code once. Joining marks it used, stores the passkey and a first recovery code, and runs the statements from `onJoin`, all in one batch. The package makes the person's id, a random UUID. If a statement of the application's fails, its error reaches the caller, nobody joined, and the invite still works.

Show the person their `recoveryCode` when they join, because nothing returns it again. When the person joined but no session could be started, the answer carries the code with `signedIn: false`.

A recovery code signs a person in once. It is held while the session starts, marked used once it has, and given back when it didn't. If the process stops in between, the code works again after a minute. The one exception to once is a database that fails twice while the code is being marked used: the person stays signed in, and the code works once more after a minute. `recoveryCodeStatus` says when it was made and used.

`makeRecoveryCode(session)` replaces the code. It takes the session as `sessions.lookup` returned it, and only a session that hasn't ended gets a code. One that ended before the call leaves the old code as it is. When the session ends during the call, the new code is deleted and the old one is gone too, so the person has no recovery code until they sign in and make one. After a rejection or a `wait` the old code may be gone as well, and nobody was given the new one, so the person makes another. If two sessions make a code at the same moment, at most one of the codes works. Check `recoveryCodeStatus`: `null` means that neither does, and the person makes another.

`startSession` decides who gets a session, for all four ways of proving oneself. An application that deletes people needs one that refuses them, as both examples show: check first, then call `startVerifiedSession(sessions)`. Only an application that never deletes anyone can leave it out.

Run `purge()` now and then to clear out attempts that nobody finished.

### Deleting a person

`deleteAll(personId)` deletes a person's passkeys, codes and used invite. That alone doesn't keep someone out who is signed in and sending requests at that moment. These five steps do, in this order, as `deleteMember` above shows:

1. Record in the application's own table that the person is deleted. `startSession` refuses them from then on, for good, so keep that record.
2. `sessions.endAll(personId)` ends the sessions they have, which only signs them out sooner, because step 4 would end them too.
3. `deleteAll(personId)` deletes what they could sign in with. A route that starts a session at that moment looks for the passkey or the code again, and sends no cookie without it.
4. `sessions.endAll(personId)` again ends a session that started since the first time.
5. `deleteAll(personId)` again deletes a passkey that such a session added.

If a step fails, run all of them again. `deleteAll` can fail with "changed too often at once" when the person sends many requests. A request that was still on its way can leave a row behind even then. It lets nobody in: the refusal in `startSession` is what keeps the person out. Calling `deleteAll` once more later deletes the row.

### Ways in

Each person has one record of the ways they can sign in: passkeys, and any email address or OAuth identity that the application adds with `addWayIn`. `removeWayIn` and removing a passkey refuse to take the last one, however many removals run at once. A recovery code isn't a way in.

That holds only between calls of this package. An application that deletes a way in through a transaction of its own, or without `removeWayIn`, can still leave a person with none. Call `removeWayIn` first and delete what it stands for afterwards.

A removed passkey stays in the record, marked, so it can never sign in or be added again. The same goes for one whose addition was undone because its session ended. When the person's other ways in were removed in the meantime, that passkey is their last one, so it stays and the addition succeeds.

### The tables

`migrations(dialect)` returns them for `migrate`. The names and columns are the same on both databases. Times are whole milliseconds since 1970, and codes are stored only as hashes. An application may join on `person_id` or point a foreign key at it, but writes to these tables only through this package.

| Table | Column | Meaning |
| --- | --- | --- |
| `credentials_passkeys` | `credential_id` | Primary key. The passkey's id as base64url. |
|  | `person_id` | Whose it is. |
|  | `user_handle` | 32 random bytes as base64url, the same for all of a person's. |
|  | `public_key` | The COSE key as base64url. |
|  | `sign_count` | The authenticator's count, or 0 when it doesn't count. |
|  | `transports` | A JSON list of how the browser can reach it. |
|  | `synced` | `1` when it is backed up, otherwise `0`. |
|  | `authenticator_id` | Which kind of authenticator the device says it is (its AAGUID). |
|  | `created_at` | When it was added. |
|  | `last_used_at` | When it last signed in. Equal to `created_at` until then. |
| `credentials_invites` | `id` | Primary key. What `revokeInvite` takes. |
|  | `code_hash` | Unique. |
|  | `person_id` | Who joined with it, or null. |
|  | `created_at` | When it was made. Only for the application, to list its invites in order. |
|  | `expires_at` | When it stops working. |
|  | `used_at` | When somebody joined with it, or null. |
| `credentials_recovery_codes` | `person_id` | Primary key. One code for each person. |
|  | `code_hash` | Unique. |
|  | `created_at` | When it was made. |
|  | `claimed_at` | When a use took hold of it, or null. |
|  | `used_at` | When it signed somebody in, or null. |
| `credentials_migrations` | `id` | Primary key. `migrate` owns this table, the record of migrations. |
|  | `applied_at` | When it was applied. |
| `credentials_guard` | `passed` | `migrate` owns this table too, and it stays empty. |

A code is four groups of four characters from Crockford's base 32 alphabet, which has no `I`, `L`, `O` or `U`. It may be typed in any case, with spaces, hyphens or other dashes, with `O` for `0`, and with `I` or `L` for `1`. The hash is the SHA-256 of the sixteen characters, in hexadecimal.

In the shared storage, `ways-in:<person>` holds `{ version: 1, waysIn: [{ kind, id, label, removed }] }` as JSON, where `<person>` is the person's id as base64url. A reader that finds another version throws instead of signing the person in, because the record may say that a passkey was removed. So release the code that reads a new version before the code that writes it. `passkeys:challenges:<challenge>` holds an attempt for five minutes.

### In the browser

`@lostgradient/credentials/browser` has a function for each ceremony. Each takes the addresses the application mounted, and none changes the page.

```ts
import {
  addPasskey,
  joinWithPasskey,
  passkeyRemoved,
  signInWithPasskey,
} from '@lostgradient/credentials/browser';

const signIn = { optionsAction: '/auth/passkey/options', verifyAction: '/auth/passkey/verify' };

// Offer passkeys in the autofill of `<input autocomplete="username webauthn">` when the page opens.
export const offered = signInWithPasskey({ ...signIn, autofill: true });

// The button takes over from the autofill, which then answers `cancelled`.
export async function pressed(): Promise<string> {
  const result = await signInWithPasskey(signIn);
  if ('error' in result) return result.error;
  return result.status;
}

export const join = (inviteCode: string) =>
  joinWithPasskey({
    optionsAction: '/auth/passkey/join/options',
    verifyAction: '/auth/passkey/join/verify',
    inviteCode,
  });

export const add = () =>
  addPasskey({
    optionsAction: '/auth/passkey/add/options',
    verifyAction: '/auth/passkey/add/verify',
  });

// After a passkey was removed, so that the browser stops offering it.
export const forget = (id: string) => passkeyRemoved({ relyingPartyId: 'app.example', id });
```

A result is `{ status: 'ok' }`, `{ status: 'cancelled' }` or `{ error }`. `cancelled` covers a closed prompt, a browser without passkey autofill, and an attempt that another one replaced, so it needs no message. A result that joined has the `recoveryCode`.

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
