# @lostgradient/chatgpt-sign-in

Signs a person in with their ChatGPT account through OpenAI's documented "Sign in with ChatGPT" flow and keeps a usable access token available. It registers the app, builds the authorization request, completes the callback, exchanges and renews tokens, and signs out. It depends on no other workspace, so any host can use it. The host supplies storage, a Fetch implementation and the callback listener.

The root entry uses only Fetch, Web Crypto and URL, so it runs on Cloudflare Workers, Node and Bun. The `./loopback-listener` entry uses Node APIs only, so it runs on Node and Bun. The `./testing` entry holds `createMemoryCredentialStore`, an in-process store for tests only: nothing in it survives the process, so a host that ships supplies a durable store.

```ts
import { createChatgptSignIn } from '@lostgradient/chatgpt-sign-in';
import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';
import { createMemoryCredentialStore } from '@lostgradient/chatgpt-sign-in/testing';

const signIn = createChatgptSignIn({
  store: createMemoryCredentialStore(), // a host supplies durable storage
  fetch: (input, init) => fetch(input, init),
  applicationName: 'My Application',
});

const listener = await startLoopbackListener();
const { authorizationUrl, attempt } = await signIn.begin({ redirectPort: listener.port });
listener.expectState(attempt.state);
// Open authorizationUrl in the system browser. Never log it: it can carry an ID token hint.
const session = await signIn.complete(await listener.callback);
await listener.close();

const { accessToken } = await signIn.getAccessToken(session.clientId);
```

To sign in again to a saved account, pass `clientId` to `begin`. To sign out, call `signOut(clientId)`.

## Storage

The package stores nothing itself. The host supplies a `CredentialStore` whose `read` returns a value with a revision and whose `write` takes the revision it expects (`undefined` for a key that must not exist) and answers `{ ok: false, reason: 'conflict' }` when the key has moved. A conflicting write loses; the package then re-reads and adopts the stored record. A write that fails for any other reason should throw: the package keeps the renewed record in memory, returns the renewed token, and saves it again on the next call without a second token request. Every failure of a store call reaches the caller as a `ChatgptSignInError` with code `store_failed`, retryable, carrying the original as `cause`.

### Sharing a store

A refresh token works once, so clients that share a store take turns. Before it sends one, a client writes a claim into the host record with a conditional write: a random identifier for the client, SHA-256 digests of the tokens it is spending, and a time 110 seconds ahead. No token is in it. Every account's claim is in that one record, so a write refused because another account's claim got there first is made again. Signing an account out removes its claim, and a claim whose time is over, unless it marks a spent token, is dropped the next time the record is written.

While another client's claim stands, `getAccessToken` sends nothing. It answers with the saved access token while that is still valid, and otherwise throws a retryable `retryable` error. A request that ends without tokens removes its claim at once. A claim whose process died lapses after its 110 seconds, and the next client sends the token: the issuer renews it if it was never used, and otherwise the client clears the tokens and throws `sign_in_again`. A client that got tokens and could not save them marks its claim spent, so no other client sends that token however old the claim is. Once the access token and the claim have both run out, another client clears the tokens and throws `sign_in_again`, and `getSession` reports `signedIn: false`; the renewal the first client still holds is then too late to save. `getSession` also reports `signedIn: false` while a sign-out runs.

These arrangements are safe:

- One process, or several clients in one process, over any store.
- Several processes, isolates or machines over one store, when the host provides all of the following.
- A host that lets only one process write and send token requests at a time, such as one that holds an exclusive lock until `ChatgptAccount.close` resolves. Its store may drop `renewals` from the host record: no other process is renewing, and a claim left by one that exited would only hide that its token is spent.

For processes that share a store, the host must provide:

- A `write` whose revision check is atomic across all of them, for the host record as well as the credential records, and a `read` that sees the latest write.
- Every process on a version of this package that claims. An older one neither writes a claim nor heeds one.
- Clocks that agree to within ten seconds. A claim's end is written by one process and judged by another, and one that ends more than two minutes ahead of the reader's clock holds nothing off.
- A `fetch` that gives up well within 110 seconds.

What a claim cannot cover, in each case with the result that both clients may have to sign in again:

- A token request still unanswered after 110 seconds, including a machine that slept partway, can be followed by another client's request for the same token.
- A store that will not keep a claim does not stop the renewal: the token is sent as it would be without one. So it is where the host record is missing or cannot be parsed. A host record that cannot be read at all stops it instead: nothing is sent, and the saved token is returned while valid.
- A process that exits holding a renewal it could not save has lost it.

A started sign-in lives in the store too, so `begin` and `complete` may run in different processes or Worker isolates: `savePending(state, value, expiresAt)` keeps the attempt, and `takePending(state)` returns it and deletes it in one atomic step, which makes a state single-use. The pending value holds the PKCE verifier; protect it like a credential.

There are two kinds of record:

- The host identifier, under the key `chatgpt-sign-in-host`: `{ version: 1, hostId, unclaimedClientId?, renewals? }` with `hostId` of the form `urn:uuid:<UUIDv4>`. It is created once, before the first authorization request, and shared by every registration. `renewals` holds the claims described above, `{ holder, tokens, until, spent? }` for each client identifier; a claim that cannot be read is ignored.
- One credential record per registration, under its issued client identifier: `{ version: 1, clientId, hostId, issuer, subject, email?, idToken, tokenType, scopes, tokens, earliestRefreshAt?, savedAt }`, where `tokens` is `{ accessToken, refreshToken, expiresAt }` or `null`.

The credential record is a persisted format. A record with another `version` is refused with `record_version_unsupported`, never read.

## Behavior

- A first sign-in registers with `client_id=dynamic_agent_client`, sends `agent_name_hint` and the saved host identifier, and saves the client identifier the callback issues. `dynamic_agent_client` is never saved.
- A sign-in that names a saved account reuses its client identifier, sends no name hint, and sends that account's kept ID token as `id_token_hint`. It sends no `login_hint`. A callback that omits `client_id` completes with the identifier the attempt named; a different one is refused.
- The redirect is `http://127.0.0.1:<port>/auth/callback`, PKCE `S256`, with a fresh state, nonce and verifier per attempt. A state is accepted once and expires after ten minutes by default (`attemptLifetimeMilliseconds`). `complete` takes the attempt from the store once, so every failure after that is final: a network failure, a 5xx, a key fetch or a store conflict throws `begin_again` (not retryable, the original as `cause`), and the host begins a new sign-in. A store call that throws keeps its own code: `store_failed`, retryable when it failed before the attempt was taken and not retryable after. The issued client identifier is saved in the host record before the code exchange, so that new sign-in reuses it instead of registering a second client; it is cleared once the sign-in completes. A callback whose `error` parameter is set throws `authorization_denied`.
- A stored account record that is malformed or has an unsupported version surfaces as `sign_in_again` with the specific reason in `reason`; `begin` and `complete` for that account replace it. A bad host record is treated as absent: a new host identifier is created and the `onDiagnostic` hook gets `{ kind: 'host_record_replaced', reason }`. It is never thrown from `begin`.
- The ID token's signature (RS256 or ES256, against the keys at the `jwks_uri` of the OpenID configuration), issuer, audience (the issued client identifier), expiry (with a one-minute clock allowance) and nonce are verified before any record is saved. An ID token is not verified again on renewal: the kept one stays as it was.
- An access token is renewed when it is within five minutes of expiry by default (`renewalWindowMilliseconds`; OpenAI states no number). Concurrent callers share one token request. A renewal replaces the access token, expiry, scopes and refresh token together and is saved, conditionally, before it is returned. A save that throws leaves the renewal held in memory, returned to the caller and saved by a later call. A store may also report that a write failed when it landed, so after a save that threw or was refused the record is read back: one holding this renewal is taken as saved, and one holding an earlier renewal of this client's, or one a refusal did not move, is written over. The token such a record holds is used up and is not sent again. A save that is refused while the record cannot be read throws `store_failed`, which is retryable: the renewal is held, reported as `not_confirmed` because another writer may have won, and nothing is sent. A renewal held after a refusal that no record has explained is not returned, and `getSession` does not describe it while the record cannot be read, until a save succeeds or a readable record settles it; a later save that throws over a record that is unreadable or gone settles nothing.
- Terminal refresh errors (`invalid_grant`, `invalid_refresh_token`, `token_expired`, `refresh_token_expired`, `refresh_token_invalidated`, `refresh_token_reused`) clear the tokens, keep the client identifier, host identifier and ID token, and throw `sign_in_again`. Before clearing, the package re-reads the store: if another process saved a newer record than the one this call started from, it adopts that record instead. `invalid_client` throws `configuration` and keeps the record. A network failure, a 5xx or a 429 throws a retryable `retryable` error and keeps the record. The package never sends a refresh token it knows to be retired.
- A sign-in asks the issuer to revoke every refresh token it receives and does not keep, and, once the new record is saved, every token it replaces. So does a renewal whose write loses to a later sign-in or to a cleared record. A token is sent only when something shows it belongs to nothing saved. A token a failed sign-in received is sent after a read shows that the saved sign-in is another one and does not hold it, and only if no sign-in saved before its code exchange held it. A replaced token is sent once the new sign-in's write has replaced the record that held it, or a read shows another sign-in there, and only when the read before the exchange succeeded. A renewal held unsaved is replaced by a sign-in saved over what it renewed, whether that sign-in was the last one saved before it or an earlier one. It is then let go, so it is never served, and is handled as a renewal that lost its write; so is a renewal that finishes, and whose write fails, after that sign-in saved. A renewal that lost its write is sent when the record names another sign-in, has been cleared or is gone. Tokens are compared, never revisions, and the record's `idToken` names its sign-in. A sign-in whose issuer hands back a token the saved sign-in held, after that token has left the record, is refused with `begin_again` instead of saved. When a read fails or a record cannot be parsed, nothing is proven: the token is not sent, and is reported as `not_confirmed`. So is a token that may be live but cannot safely be sent, such as a renewal that lost its write to an older token of its own sign-in. `complete` never waits for these revocations, and they do not change its outcome. `settleRevocations()` waits for those started so far and returns `{ clientId, outcome }`, at most one for each client identifier with `not_confirmed` outweighing the rest, naming no token. Each outcome is returned once, and a host that never calls it holds one for each client. A short-lived host calls it before it exits, under its own limit on the requests `fetch` sends. `onDiagnostic` is told `dropped_token_unconfirmed`, with nothing else, for each dropped token that was not confirmed. Three limits remain. A store whose write can land after the read-back could have the token that write saved revoked (the shipped stores write synchronously, so theirs cannot). A process that exits holding a renewal it could not save leaves a live token. And an issuer that hands one refresh token to a second code exchange can, in some orders of overlapping sign-ins and renewals, have the saved token revoked: it is saved between the two reads, comes back under a new identity token that a late renewal takes for another sign-in, or was already spent by a renewal not yet saved. Nothing shows that the live issuer does this. What the issuer does beyond that is its own: OpenAI documents revoking the refresh token as ending "the renewable session" and does not say what else it ends. RFC 7009 (section 2.1) lets a server end the other tokens of the same authorization grant. That a later sign-in under the same client identifier is a separate grant at OpenAI is not stated by its documentation and has not been checked against the live issuer. A token the process never received, because the request was cut off, cannot be revoked. A token can also be sent twice. A revocation still running is joined, but a finished one is not remembered: when two sign-ins overlap and one's save throws, or a sign-in saves between a sign-out's revocation and its clear, both operations send the same replaced token. The second send is harmless. RFC 7009 (section 2.2) has a server answer 200 for a token that is already invalid, as OpenAI does, and a token is only ever sent when it belongs to nothing saved.
- `getSession` answers from the saved record, or from a renewal this client holds because its save failed. It reads the record before it answers from a held one, and drops the held one when the record names another sign-in; `getAccessToken` tries to save it first and, when that write fails, does the same. So once a sign-in has saved, an earlier one is described only in these cases. A call that read the record before the save landed answers from what it read. While the record cannot be read or parsed, a held renewal of an earlier sign-in that the store has refused no write of is still described when this client has not seen the new one saved: another client or process saved it; or this client's save threw and reading it back failed, or showed a different sign-in from its own; or the held renewal was made from a record this client read after its own save had begun, and it was not the record that save replaced. In every other case, a client that saw its own save land (the write returned, or the read-back showed it) stops describing what that save replaced, and anything renewed from a record read before the save began, even while the store cannot be read, and the call fails with `store_failed` instead. `getAccessToken` does not renew a record it read while a sign-in save began in this client, because the record may be that sign-in: it reads again, and if saves keep beginning through every read it throws `store_conflict`, which is retryable, with nothing sent.
- A session whose granted scopes lack `chatgpt.tokens.use.direct` is kept, and reports `planUse: 'not_granted'`. The package makes no inference call and never switches billing path; the host decides what to do with that.
- `signOut` posts the refresh token to the `revocation_endpoint` of the OpenID configuration and clears the tokens locally whether or not the issuer confirms, unless the stored record keeps changing during sign-out, in which case the result says they were not cleared (`clearedLocally: false`). It reports `confirmed` (an HTTP 200, which OpenAI also answers for a token that was already invalid), `already_invalid` (a refusal that names the token as invalid, or no token held to revoke) or `not_confirmed` (any other answer, or no confirmation after the retries). A network failure or a 5xx is asked again, three attempts in all, with a delay (500 then 1000 milliseconds) that goes through the `wait` option; a 4xx is not retried. Sign-out first fences renewals in its own process: no renewal starts (a `getAccessToken` meanwhile throws `sign_in_again` with reason `signed_out`) and one in flight is awaited. Because the store is shared, the durable record is fenced too: sign-out reads the record, revokes its refresh token, and clears the tokens only by a write against the revision it read. If another process saved a newer record meanwhile (a renewal, or a completed sign-in), it reads again, revokes that refresh token as well and tries the clear again, up to four passes. If the record still keeps moving, the result is `{ revocation: 'not_confirmed', clearedLocally: false }` and the record is left as it stands; sign-out never clears a refresh token it has not sent for revocation, except one that a renewal it holds unsaved has already used up. A second `signOut` for the same account while one runs joins it and gets its result or its failure.
- `startLoopbackListener` takes `signal`, `lifetimeMilliseconds` (ten minutes) and `wait`. Call `listener.expectState(attempt.state)` after `begin`: a request without that state gets a 400 page and the listener keeps waiting. An abort, the lifetime running out or `close()` rejects `callback` with `listener_aborted`, `listener_timeout` or `listener_closed` and releases the port. A callback carrying `error` shows a failure page and resolves, so `complete` reports it.
- `earliest_refresh_at` is kept in the record and never acted on; OpenAI does not state what it means.

Errors are `ChatgptSignInError` values with a fixed `code`. Their messages never hold a token, a code or a response body; an issuer error code appears only when it is a plain lower-case word.

## Account workflow

`createChatgptAccount` runs the whole lifecycle of one connection for a host that is not Interborough: begin, completion, the active account, renewal, a catalog refresh and disconnect. It reuses `createChatgptSignIn` for registration, PKCE, token exchange, validation and renewal, and adds no OAuth client. It starts no server: the host injects `listen` (the `./loopback-listener` entry fits it), so the runtime-specific part stays outside the root entry.

```ts
import { createChatgptAccount } from '@lostgradient/chatgpt-sign-in';
import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';

const account = createChatgptAccount<ModelCatalog>({
  scope: { owner: 'owner-1', installation: 'installation-1' },
  store, // the host's durable CredentialStore
  fetch, // the issuer transport
  applicationName: 'My Host',
  authority: async () => ({ owner, installation, epoch, revoked, deploymentAvailable }),
  listen: ({ signal }) => startLoopbackListener({ signal }),
  notify: (transition) => console.log(transition.kind),
  fetchCatalog: (token, signal) => listModels(token, signal),
});

const { authorizationUrl, completion } = await account.begin(); // never log the URL
const outcome = await completion; // { status: 'completed' } or { status: 'refused', reason }
```

The workflow keeps no authorization state. `authority` returns the host's current `{ owner, installation, epoch, revoked, deploymentAvailable }` and is read at the start of every operation and again after every await; `epoch` is a non-empty string and `deploymentAvailable` means what it means in `@lostgradient/model-connections`' `DiscoverySnapshot`, whose `./chatgpt-account` entry maps this authority and the workflow's transitions onto discovery and admission. A malformed answer (a numeric epoch included), a throw, another owner or installation, a revoked connection or a deployment that is not available (a remote home) refuses with a fixed reason, before a listener starts and before anything is written. The host advances `epoch` on every sign-out, sign-in, revocation, replacement and disconnect; a sign-in or a renewal that straddles a change is refused, and a credential the exchange had already saved is revoked and cleared, with no pointer written.

- `begin()`: starts one sign-in and returns `{ attemptId, authorizationUrl, completion }`. `completion` never rejects. A second `begin` cancels the first and discards its verifier from the store, so a later sign-in never meets an old pending state. The attempt is bound to the epoch it started under.
- `cancel(attemptId)`: closes the listener (the `listen` signal aborts), discards the verifier and settles `completion` as refused `cancelled`. A sign-in already completing is left to finish.
- `active()`: `{ state, email?, accountId?, reason?, pending }` (`accountId` is the issuer's subject, present only when signed in) with `state` one of `signed-in`, `signed-out`, `reauthorize`, `plan-not-granted`, `none` or `unavailable`. It reads storage and the authority only and holds no token.
- `accessToken()`: a token, renewed first inside the window; callers share one request. The reply is returned only if the authority and the pointer still name the same account, so a renewal that lands after a sign-out or an epoch change throws and returns nothing.
- `refreshCatalog()`: calls `fetchCatalog(token, signal)` and returns `{ ok: true, catalog }`, or `{ ok: false, reason }` when the account changed meanwhile. The workflow caches neither the token nor the catalog; the host invalidates its own cache on a transition.
- `signOut()`: marks the pointer signed out first (a durable fence), then revokes and clears through the sign-in package. It works for a revoked connection and refuses on an ineligible one. The result is the package's `SignOutResult`.
- `settleRevocations()`: the sign-in package's method of the same name. `idle()` and `close()` do not wait for revocations. The workflow passes its `onDiagnostic` option to the sign-in package.
- `idle()` and `close()`: settle every started sign-in; `close()` cancels a waiting one.

`notify` receives only `{ kind: 'signed-in' | 'signed-out' | 'reauthorize' | 'cancelled' }` and `{ kind: 'refused', reason }` with an `epoch`: never a token, an authorization URL or an error. Errors are `ChatgptAccountError` with a fixed `reason` and no `cause`.

The account pointer is the host's `chatgpt-account` record (`pointerKey` changes it): `{ version: 1, clientId, signedOut? }`. `parseAccountPointer` reads it from own properties only and refuses a non-object, another version (`unsupported_version`), an empty or non-text `clientId` and a `signedOut` that is not a boolean. A `catalog` field an earlier host saved is read past and dropped on the next write. `parseAccountAuthority` is the same kind of parser for the authority's answer.

`createExampleHost` from `./testing` is a complete independent host in memory: a fake issuer, a disposable store that records its writes, a mutable authority, synthetic redirects (`redirect`, `listeners[n].deliver`) and a listener that opens no port. `account.test.ts` uses it for two sequential sessions over one store, the headless cancellation path and an ineligible remote home.

## Out of scope

Calling the Responses API, listing models, a device-code flow (OpenAI describes none), and any host screen.
