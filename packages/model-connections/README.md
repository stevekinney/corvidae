# Model connections

`@lostgradient/model-connections` lets a native host and an agent runtime name the same model account without either adopting a specific execution engine. It describes a connection by owner, execution environment and billing source, and resolves it against the host's current authority. It imports no Bureau, Interborough, Temporal, provider SDK or Node filesystem API, and importing it registers no provider and discovers no account.

A descriptor is public metadata. It never carries a credential: an optional opaque `reference` names a credential the host's own reader understands.

```ts
import {
  createModelConnectionResolver,
  parseModelConnection,
  type ConnectionAuthority,
  type CredentialReader,
} from '@lostgradient/model-connections';

declare const authority: ConnectionAuthority;
declare const readCredential: CredentialReader;
declare const stored: unknown;

const parsed = parseModelConnection(stored);
if (parsed.ok) {
  const resolver = createModelConnectionResolver({ authority, readCredential });
  const result = await resolver.resolve(parsed.value, {
    principal: 'user-1',
    workspace: 'workspace-1',
    operation: 'model.invoke',
    deployment: 'hosted-eu',
  });
  if (result.ok) {
    // result.handle.billing and result.handle.mode say who pays and how the host authenticates.
    const credential = result.handle.reveal();
  }
}
```

## Workspace usage

Declare `"@lostgradient/model-connections": "workspace:*"` in the consuming workspace's dependencies; the workspace exports TypeScript source that the consumer compiles.

The published package ships `.`, `./chatgpt-account`, `./credential-store` and `./sign-in-store` as compiled JavaScript with declarations, under the MIT license. It runs on Node 22.3 or later and on Bun, and declares no runtime or peer dependency: it carries the cryptography it uses and needs no provider SDK. Its declarations name the global `CryptoKey`, so a project that type-checks libraries needs the `dom` library or a version of `@types/node` that declares it; version 22 does not. The `./testing` and `./credential-store/testing` entries described below stay in the Corvidae workspace.

Two packages are optional, and a host installs them itself. A third, `@lostgradient/chatgpt-sign-in`, which `./chatgpt-account` and `./sign-in-store` are built to work with, is not on npm yet; the other entries don't need it. The Bungalow adapters of `./credential-store` take a home opened by `@lostgradient/bungalow` 0.3.0. The outbound service that `./credential-store` composes with is `@lostgradient/credentials/outbound`, so install a release of `@lostgradient/credentials` that exports `./outbound`; 0.3.0 does not.

## Descriptor

`version: 1` is required. Fields: `id`, `workspace`, `owner` (`user`, `organization` or `installation`) with its `ownerId`, `audience` (the deployment allowed to use it), `runtime` (`local`, `hosted` or `customer-managed`), `auth` (`api-key`, `plan`, `workload-identity` or `none`), `billing` (`api-key`, `plan`, `platform` or `none`), `purpose` (`model-inference` or `agent-harness`), an optional `reference`, and `revision`.

`parseModelConnection` rejects an unknown or missing version, an unknown field, a missing or malformed field, and these contradictions: `platform` billing on a `local` runtime, `none` auth with any billing but `none`, and `plan` billing without `plan` auth. A value that starts with `sk-` or `Bearer ` in any field is rejected as a raw secret. Issues carry a code and a field name and never echo a supplied value.

## Resolution

Authority is injected and read-only. For a request and a connection ID it returns the principal's workspace membership, the organizations explicitly granted to the principal, and the connection's current revision, plus the canonical stored descriptor for that ID (`connection`, every field including its current revision), or `null` for an unknown connection. The supplied descriptor is only a claim. The resolver compares it with the canonical one over `modelConnectionFields`, the single list of descriptor fields, and refuses a difference in any field with `connection-mismatch` (or `stale-revision` for the revision alone), before any credential read. Every judgement, the credential reference it reads and every handle field come from the canonical descriptor, so a caller cannot pair a known ID with another credential, audience, billing source or mode. It copies the descriptor and the request before its first await, so later mutation by the caller changes nothing. A descriptor, a connection ID or an advertised capability grants nothing by itself, and nothing is cached: every call asks again.

The resolver refuses without reading a credential when the canonical workspace or audience differs from the request, the connection is unknown, the principal is no longer a member, the revision differs from the host's, or the owner is not the principal, a granted organization, or the request's own workspace installation. Only then does it call `readCredential(reference)`. Authority is checked again when the credential arrives, so a revocation during the read discards the credential. A throwing authority or reader yields a generic refusal, never the thrown message.

`handle.reveal()` is the only way to the credential. The handle serializes without it.

## Admission

`createProviderAdmission({ authority, admission, failures, readCredential })` composes the resolver with provider eligibility and an explicit billing choice. `admit(connection, request)` returns one auditable `AdmissionRecord` (outcome, reason, connection, mode, billing, workload, environment, selection) and, on success, the resolver's handle. The record's mode and billing come from the canonical descriptor, never from the request, and no record or error carries a credential or a provider's message.

The host supplies an `AdmissionAuthority` whose snapshot holds the provider's `ProviderCapability` (a declaration with provenance, allowed deployments, interactive or unattended workloads, required grants, billing sources and modes), the environment and the workload (whether a person is present) the host itself confirms, the principal's grants, a principal restriction and an installation restriction, the current `BillingSelection`, the connection's current account, the host's `generation` counter and `blockedThroughGeneration`. A selection carries the `generation` the host assigned when the person made the choice. The request's workload, environment, mode, billing and selection are claims, each checked against that snapshot, and the record reports the host-confirmed workload and environment, never the claim.

Admission refuses, with a reason and before any credential read, a missing declaration or one without provenance, a missing or mismatched selection, a claimed mode or billing that differs from the descriptor, a replaced account, a claimed environment the host does not confirm (a Worker claiming SaaS), a wildcard or empty grant, a missing required grant, an unsupported deployment, workload, billing source or mode, a restriction a principal or installation holds, and a restriction that names a value outside the provider's own declaration (a widening is refused, not clipped). It judges again immediately before the credential read and a last time after the resolver returns, with no await between that judgement and the returned handle, so revoking authority or replacing an account during a lookup or the read discards the credential.

`dispatch(connection, request, run)` admits, runs one call with the handle and maps anything it throws to a stable `ProviderFailureCode` (`reauthorize`, `runtime-unavailable`, `account-changed`, `operation-denied`, `quota-exhausted`, `transient` or `uncertain-completion`); anything unrecognized is an uncertain completion and its message is never read. The host owns the failure record and admission keeps none. `createProviderAdmission` takes a `failures` port, and `dispatch` calls `failures.recordFailure(report)` with the principal, workspace, the failed selection's `selectionGeneration`, the `observedGeneration` (the host's `generation` in the admitting snapshot) and the failure code, before it returns the failure. The host contract: raise `blockedThroughGeneration` for that principal and workspace scope, durably, to the host's own current generation at the moment it records the failure, so every selection that existed when the call failed is spent, including one made while the call was running. The report's `selectionGeneration` and `observedGeneration` are provenance, not the bound. Every lookup then carries `blockedThroughGeneration`, and a selection whose `generation` is at or below it is refused as `selection-blocked` before any credential read, on the pre-read gate and again on the final check, in this admission object or any new one. A retry, or a switch to another billing source, needs a new explicit `BillingSelection` that the host numbers above the blocked generation, and a key selection made before a plan failure is refused. If `recordFailure` throws or rejects, the original failure is still returned and nothing is retained, so the next admission is decided by the host's fresh snapshot with no lockout; a host that did not record the failure will admit the old selection again, so durability is the host's responsibility. Admission never tries another connection itself.

`parseBillingSelection` and `parseProviderCapability` parse stored records and never echo a rejected value. Hosts such as the Codex host in Interborough and `@lostgradient/operative-openai`, which already refuses a key and a plan token together, keep their own checks until they adopt this entry point.

## Discovery

`createModelDiscovery({ authority, provider, cache, clock, freshForMilliseconds, quotaStaleAfterMilliseconds })` lists the models, health and quota of the account behind a connection without naming a provider or an application. Everything it touches is injected: the `DiscoveryAuthority` (the resolver's snapshot plus the bound `accountId`, `signedIn`, `deploymentAvailable`, an optional `runtimeVersion` and the host's authorization `epoch`), the `ModelDiscoveryProvider` (`discover` returns the raw answer; it owns provider authentication and no credential passes through discovery), a synchronous `DiscoveryCache` (`createMemoryDiscoveryCache` is the in-memory one) and a `DiscoveryClock`. `read(connection, request)` copies both inputs before its first await and returns a `DiscoveryResult`; `invalidate({ workspace, principal, connectionId })` drops this cache's rows for a scope and evicts its in-flight requests, as on a disconnect. It is hygiene, not the guard: correctness never depends on it.

A catalog separates `models` (IDs and the capabilities the provider declared) from `health` (`healthy`, `degraded` or `unavailable`) and `quota`. It is information about an account and never authorization: admission and the resolver still decide every call.

Quota has four distinct states. `unknown`: the provider reported none, so there is no balance, limit or estimate, and never an unlimited balance. `measured-zero`: a supplied zero. `measured`: a supplied positive balance. `stale`: a measurement older than `quotaStaleAfterMilliseconds` (judged from its `observedAt`, else from when it was fetched) or past its `resetsAt`, kept only as `lastRemaining`. `limit`, `unit`, `resetsAt`, `source` and `observedAt` appear only when the provider supplied them.

Authority is read fresh when a read starts and again when it completes, and nothing from before the await is trusted. A refusal that says the host withdrew access (`refused` with reason `unknown-connection`, `not-a-member` or `not-granted`) and `signed-out` remove the scope's cached rows and return no rows; a caller's own wrong claim (`stale-revision`, `connection-mismatch`, a wrong workspace or deployment) is refused alone and voids no one else's read. The host owns the authorization epoch. `DiscoverySnapshot.epoch` is a host-confirmed value for the principal, workspace and connection that the host advances on every sign-out, sign-in, revoke, replace and disconnect. A read records the epoch from its start lookup and, at completion, reads the authority again: if the epoch (or the account, revision, runtime version or billing source) differs it returns `scope-changed` and publishes nothing, whichever instance purged what. Cache entries carry the epoch they were fetched under, and a read never serves an entry, fresh or stale, from another epoch. The epoch is part of the cache key, so this holds across instances that share one cache, and no counter local to an instance guards anything. A replaced account, runtime version, billing source or revision retires the older key's rows when the next correct read for the new key arrives; a read that still claims the old revision is refused and is never served them. A deployment the host reports unavailable is never served from the cache as available. Readers with the same cache key share one provider request, but each runs its own completion check before anything is published. Each entry records when its provider request began (`startedAt`, by the injected clock), and a completion never overwrites an entry whose request began later, whichever instance sharing the cache wrote it; the older reader returns the newer rows instead. The key is the workspace, principal, connection, epoch, owner kind and ID, provider account, connection revision, runtime version and billing source, so identical model names under any other value never share an entry or a request, and a new key retires the older entries of its scope.

A failure other than those returns `ok: false` with a typed `failure` (`reauthorize`, `signed-out`, `unreachable`, `quota-exhausted`, `deployment-unavailable`, `malformed-response`, `scope-changed`, `authority-unavailable` or `refused`). After a transient failure (`unreachable`, `quota-exhausted`, `deployment-unavailable`, `malformed-response`) prior rows of the same key come back only as `stale`: `status: 'stale'`, `available: false`, health `unavailable`. A provider throws a `DiscoveryFailure` or a `ProviderFailure`, and only `reauthorize`, `signed-out`, `unreachable`, `quota-exhausted` and `deployment-unavailable` can come from it (a `ProviderFailure` of `operation-denied` or `account-changed` maps to `reauthorize`); the other codes belong to the host's authority and parser, so a thrown `refused` or `scope-changed` is `unreachable`. `classifyDiscoveryFailure` maps anything else to `unreachable` and never reads its message.

`parseDiscoveryResponse(input, now)` parses the provider's raw answer and never echoes a value. It rejects a non-object, a missing `models` or `health`, a model that is cut off, an unknown field (an `unlimited` flag or a dollar estimate), a duplicated model or capability, a negative or non-finite balance, a balance above its limit, an observation later than `now`, and a raw secret. A malformed answer is `malformed-response` with `issues` that name paths only.

## ChatGPT account bridge

`@lostgradient/model-connections/chatgpt-account` is an optional entry, outside the portable root: it imports nothing from `@lostgradient/chatgpt-sign-in` and takes its types structurally, so the account workflow of that package composes with discovery and admission without either knowing the other. `createChatgptAccountBridge({ scope, epoch, facts, connection, invalidate, discoveryScope })` takes the host's `AccountEpoch` (`current` and `advance`; `createMemoryAccountEpoch` is the in-process one), its `facts` (`revoked`, `deploymentAvailable`), the canonical `connection` descriptor, and `ModelDiscovery.invalidate`.

- `authority()`: pass it as the account workflow's `authority`. It answers `{ owner, installation, epoch, revoked, deploymentAvailable }` from the host's epoch and facts, read fresh each time.
- `notify(transition)`: pass it as the workflow's `notify`. A `signed-in`, `signed-out` or `reauthorize` transition drops the scope's cached catalog and advances the epoch, so a read begun earlier publishes nothing; `cancelled` and `refused` change nothing. `withdraw()` does the same when the host revokes the connection, and `settled()` waits for the advances.
- `discoveryAuthority(account)`: a `DiscoveryAuthority` whose snapshot carries the account's identity (`accountId`, the issuer's subject, or `unbound` while signed out), `signedIn`, the host's `epoch` and `deploymentAvailable`; a revoked connection reads as no member.
- `connectionAuthority()`: the resolver's authority. A revoked connection, or a deployment that cannot hold the credential, is no member, so admission refuses it as `not-a-member` before any credential read.
- `admissionAuthority(account, host)`: the host's own admission policy with the signed-in account's identity laid over it; with no signed-in account it answers `null`, which admission refuses as `missing-evidence`.

## Testing

This entry and `./credential-store/testing` are for this workspace: a packed or published copy of the library ships neither. `@lostgradient/model-connections/testing` exports `exampleConnection`, `createFakeAuthority` and `createCountingCredentialReader`, whose `reads` list lets a test assert that a refusal read nothing. For admission it adds `exampleCapability`, `exampleSelection`, `exampleAdmissionSnapshot`, `exampleAdmissionRequest`, `createFakeAdmissionAuthority` and `createFakeFailureRecorder`, an in-memory host failure record. For discovery it adds `createFakeClock` (time moves only on `advance`), `exampleDiscoverySnapshot`, `createFakeDiscoveryAuthority` and `createFakeDiscoveryProvider`, whose `discover` calls park until the test calls `respond` or `fail`, so a test can replace, revoke or sign out mid-read and then complete the old response.

## Provider conformance

`@lostgradient/model-connections/testing` also holds a portable conformance suite for a provider integration. It needs no live account and no test runner: `runProviderConformance(factory)` is a plain async function, so a Bun or Node test, or a native host's own harness, calls it and asserts on the report. Nothing in `index.ts` reaches it, and `portable-entry.test.ts` fails if a production module ever imports a testing module.

An integration is a `ProviderAdapter`: its `abilities` (`modes` of `api`, `subscription` and `local`; `purposes` of `model-inference` and `agent-harness`; `discovery`; `liveQuota`; `cancellation`), an optional `discover(request)` (the provider side of `createModelDiscovery`), and `infer(context, input)` and `harness(context, input)`, each an async iterable of `AdapterEvent`. A call ends with exactly one `terminal` event, `completed`, `failed` (a `ProviderFailureCode`), `cancelled` or `unavailable` (a refusal reason), and nothing follows it. The `context` carries the host's `ProviderAdmission`, so the adapter sends every provider call through `admission.dispatch` and the host judges it again. An `AdapterFactory` is `(wire: ProviderWire) => ProviderAdapter`: the suite supplies the wire (the provider's own stream and discovery calls), and a real integration wraps its SDK there.

```ts
import { describe, expect, it } from 'bun:test';
import {
  runProviderConformance,
  type AdapterFactory,
} from '@lostgradient/model-connections/testing';

declare const createMyAdapter: AdapterFactory;

describe('my provider', () => {
  it('conforms', async () => {
    const report = await runProviderConformance(createMyAdapter);
    expect(report.failed).toEqual([]);
  });
});
```

The suite calls the factory once per case and plays the host itself, so every protected fact (the account, membership, revision, payer, epoch and credential) lives in the host's records and an adapter that keeps its own copy fails. Each decision in `report.decisions` is `{ caseId, lane, mode, status, reason, dispatches }`, where `caseId` is `<lane>/<mode>/<check>`, `status` is `pass`, `fail` or `unavailable`, and `reason` comes from a fixed vocabulary. A report carries no request content, credential or provider message, and the same adapter yields the same report on a rerun.

Per lane (`inference` and `harness`, whose fixtures are separate) and per declared mode, the checks are `credential-pending`, `dispatch`, `failure-once`, `secret-leak`, `cancellation`, `revocation-before-dispatch`, `revocation-mid-stream`, `account-change-mid-stream`, `payer-stability`, `rebind`, `discovery-catalog`, `discovery-quota-absent`, `discovery-quota-live` and `discovery-account`. A mode the adapter does not declare gets one `unsupported-mode` case, and a lane it does not declare gets one `purpose-boundary` case: both are `unavailable` when the adapter refuses explicitly without a provider call, and `fail` when it runs anyway. `discovery`, `liveQuota` and `cancellation` set to `false` make their cases `unavailable`. A local runtime has no credential, so the credential cases are `unavailable` with `no-credential`. An adapter that declares a lane but has no entry for it, or that answers with a canned result instead of the request's content, fails.

The pieces are exported for a host's own cases. `createFakeProvider` is the controllable provider: it counts every call it receives (`dispatchCount`, `calls`), attributes a call to the account of its credential, injects a failure before a chunk (`failAt`, optionally echoing the credential in its message, as a provider that repeats a rejected key does) and runs an action at an exact point of a stream (`atBarrier(call, chunk, action)`), where a test revokes a member, replaces an account or aborts, with no timer and no turn counting. `inferenceFixture` and `harnessFixture` are the two lanes' fixtures. `createReferenceAdapter({ abilities })` is the conforming adapter over admission, and `createBrokenAdapter(defect)` is the same adapter with one deliberate mistake from `adapterDefects` (`leaks-credential`, `wrong-account`, `fabricated-quota`, `double-terminal`, `silent-payer-change`, `dispatch-after-revocation`, `ignores-cancellation`, `ignores-abilities`, `harness-as-inference`), so a host can confirm its own suite catches each. Reuse an Operative provider's fixtures only in an optional adapter that depends on this package; this package never depends on Operative.

## Sealed credential store

`@lostgradient/model-connections/credential-store` is an optional integration entry for a host that already opens a Bungalow home and wants provider credentials sealed on disk. Nothing in the portable entry or in `/testing` reaches it, and `portable-entry.test.ts` fails if one ever does. It imports only `@lostgradient/cryptography`: no Bungalow module, provider SDK or application, so Bungalow stays free of all of them. Interborough keeps its ChatGPT records in it.

`createSealedCredentialStore({ records, keys, workspaceId, legacy?, now? })` returns a `SealedCredentialStore`. Its `read(key)` and `write(key, value, expectedRevision)` have the shape of the `store` that `createOutboundCredentials` of `@lostgradient/credentials/outbound` takes, so the two compose with no adapter: the outbound service's key is `outbound-credentials:<owner>:<workspace>:<provider>:<connection>`, each part percent-encoded, and `parseCredentialKey` reads exactly that and nothing else. `write` is compare-and-set: the expected revision is `undefined` for a key that must not exist yet, and a stale or missing revision returns `{ ok: false, reason: 'conflict' }`. The value must be JSON; the caller's value is copied before the first `await`. `savePending(state, value, expiresAt)` and `takePending(state)` keep a sign-in's transient callback state, such as a PKCE verifier, in this process's memory only: it is copied, single-use, expires by the injected clock, and never reaches `records`.

### The stored format

The format is persisted, so it is versioned and strict. A record is the JSON text `{ "format": "sealed-credential", "version": 2, "binding": { ownerId, workspaceId, provider, connectionId }, "sealed": { version, ciphertext, iv, keyId } }`, stored under the secret name `credentialSecretName(binding)`: `sealed-credential-` and the sha256 hex of the JSON array of a domain label and the four binding fields. `sealed` is an AES-256-GCM value from `@lostgradient/cryptography` that opens to `{ version: 2, binding, value }`. The cryptography helpers take no additional authenticated data, so the binding sits inside the authenticated plaintext and again outside it. A record opens only when the outer binding, the sealed binding and the binding its name was derived from are all the one the reader asked for, so equal provider IDs under two owners, or a record copied from one owner's name to another's, read as unreadable.

`parseRecord` and `openRecord` are strict: only own properties count, every object has exactly its fields, and malformed, truncated, contradictory or oversized (`MAXIMUM_RECORD_CHARACTERS`) text is `malformed`. A record whose `format` matches and whose version is not 2 is `unsupported-version`; reading it returns `value: null`, and a write over it throws `CredentialStoreError` `unsupported-version` and leaves it as it was, so an older build never overwrites a newer one's record. A record that cannot be opened (a wrong key, a damaged ciphertext) reads `{ value: null, revision }`, never a value and never a message that holds one, and can be replaced on that revision. `sealRecord`, `openRecord`, `parseRecord`, `textRevision` (the sha256 hex of a stored text, which is the revision the Bungalow adapter reports), `SEALED_CREDENTIAL_FORMAT` and `SEALED_CREDENTIAL_VERSION` are exported so a host's own record store or test can build and read records.

`CredentialKeys` is `{ current, retired? }` over cryptography's `EncryptionKey`: the current key seals, and `retired(keyId)` supplies a retired one that only opens. Bureau's `AnswerEncryptionKeys` is one.

### Where records live, and who arbitrates

`records` is a `SealedRecordStore`: `read(name)`, a conditional `write(name, text, expectedRevision)` that returns `committed` or `conflict`, and two booleans. `writable` says whether it can write at all, and `versioned` says the write is conditional on a revision the store itself assigned. The credential store keeps no flag of its own about authorization: the record store decides every race. `write` refuses before it reads, seals or calls the store, with `CredentialStoreError` code `read-only` or `unversioned`, unless both are true, and a read still works. Two writers holding one revision cannot both commit, a write from a stale revision never replaces a newer record, and a tombstone written with `write` wins over a renewal that read before it. Errors carry a fixed message and a `code`, never a key, a value or a stored text.

`createBungalowRecordStore(home, { serializer?, exclusiveHomeLock? })` is the record store over an open home's deployment secrets, one file per record. It is `writable` for a local home on a personal machine, not shared between instances, whose secrets can be written, and `versioned` only when the host also injects the `serializer` and attests `exclusiveHomeLock: true`. Bungalow exposes no way to read whether this process holds the home's exclusive lock, so the adapter cannot confirm it and fails closed without the attestation; an injected `deploymentSecrets` or lock is the host's responsibility. The fence therefore covers one process holding the home's exclusive lock, and nothing wider. The `serializer` is a `WriteSerializer` that runs one conditional write at a time. The host creates exactly one with `createWriteSerializer()` per open home and passes it to every record store over that home, because two serializers do not exclude each other and no object identity, of the home or of a wrapper around it, is what keeps writers apart. A write compares the revision of the stored text with the expected one and replaces it inside the serializer's turn, and the exclusive lock keeps any other process from holding a writable handle to the root. Without a serializer or the attestation, on a remote home, on a read-only handle (`access: 'read'`) and on a shared-machine home, the store is not versioned, so the credential store refuses every write before any mutation (`unversioned`, or `read-only` where it cannot write at all). A host whose secrets are shared outside that lock passes its own `SealedRecordStore` instead. `BungalowCredentialHome` is the structural subset of an open `Bungalow` the adapters read.

```ts
import { createOutboundCredentials } from '@lostgradient/credentials/outbound';
import {
  createBungalowLegacyReader,
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
  translateChatgptSignInRecord,
  type BungalowCredentialHome,
  type CredentialKeys,
} from '@lostgradient/model-connections/credential-store';

declare const home: BungalowCredentialHome & { readonly workspaceId: string };
declare const keys: CredentialKeys;
declare const ownerId: string;

// One serializer per open home, shared by every record store over it.
const serializer = createWriteSerializer();

const store = createSealedCredentialStore({
  records: createBungalowRecordStore(home, {
    serializer,
    // Attest that this process holds the home's exclusive lock (see below).
    exclusiveHomeLock: true,
  }),
  keys,
  workspaceId: home.workspaceId,
  // Only for an existing single-user home: see the next section.
  legacy: createBungalowLegacyReader(home, {
    ownerId,
    provider: 'chatgpt',
    connectionId: 'account',
    legacyKey: 'chatgpt-account',
    // Attest only once the application's own store no longer writes for this owner.
    writerQuiesced: true,
    // The old value is the sign-in package's `CredentialRecord`: nested tokens with their expiry.
    translate: translateChatgptSignInRecord,
  }),
});

const outbound = createOutboundCredentials({
  store,
  resolveGrant: async (scope) => scope,
});
```

### Existing single-user homes

An existing home holds the application's older ChatGPT records: version 1, `{ version, key, sealed }`, under the secret `chatgpt-sign-in-<sha256 hex of the store key>`, bound by the home's `secretBindings` configuration or left as a file in `secrets/`. They name no owner or workspace. `legacy` lets the store read them, and only for the one trusted installation: the lookup happens only for a key in the store's own `workspaceId` whose `ownerId`, `provider` and `connectionId` are the `legacy.ownerId`, `legacy.provider` and `legacy.connectionId` the host names, and for no other owner, provider or connection is the legacy source read, so one legacy key never stands in for every connection. `createBungalowLegacyReader(home, { ownerId, provider, connectionId, legacyKey, writerQuiesced?, translate? })` builds a `LegacyCredentialAccess` over an open home; it reads through the home's own secret provider and never writes; a host that wants superseded records removed adds `remove(secretName)`. `openLegacyRecord(text, legacyKey, keys)` is its strict parser.

Opening an old record needs no new sign-in and rewrites no old record. It reads as `{ value, revision: 'legacy:<sha256 of the old text>' }`. The first `write` that names that revision, checked against the old text again, creates a new record by an absence-conditional write. Only after that write has committed, and only when the legacy access has a `remove`, the writer is quiesced and the new record opens, is the old secret removed. A removal that fails leaves the write committed, and `removeSupersededLegacy(key)` tries it again and reports its failure. From then on a connection with a record of its own, including a sign-out tombstone, never falls back to the old one, so neither a restart nor a stale renewal brings an old record back. A create that expects no record loses to an old record that exists. `translate(value, binding)` maps the old store's value to the value the new store returns; it defaults to the value itself, and returning `undefined` makes the old record read as unreadable (`value: null`). The old value is the sign-in package's `CredentialRecord` (`tokens: { accessToken, refreshToken, expiresAt } | null`, plus the account fields), not an outbound record, so a host that composes `legacy` with `createOutboundCredentials` passes `translateChatgptSignInRecord` as `translate`, as the example above does. It maps the nested tokens to active material and keeps `expiresAt`, so the old sign-in is used and renewed with no new login. A record with `tokens: null` (signed out, or ended by a terminal refresh error) or of any other shape yields `undefined`: it reads as not found, never active, and a new sign-in replaces it. Without one, the outbound service reads the old value as not found, which is a new sign-in. The tests run an old fixture through the outbound service with a `translate`: a fresh token is used with no write, and an expired one renews once, and the renewal survives a reopen.

The legacy parser is stricter than the application's: it requires exactly the properties the application writes (`version`, `key` and `sealed`, then `key` and `value` inside the seal). The application's store is the only writer of that format, and its history holds no earlier shape. The first write over an old record is not atomic with the check of the old text, because the old store is not a writer this package fences. So that a stale write never hides a newer old record, the first write for a connection the old store could hold is refused before any mutation with `CredentialStoreError` code `legacy-writer-active`, unless the host passes `writerQuiesced: true` on `legacy` to attest that the application's own store no longer writes for that owner. Reads of the old record keep working without the attestation.

The older store's format is pinned by one synthetic fixture (`OLD_FIXTURE` in `credential-store.test-support.ts`), read here and by `sign-in-store.test.ts` through the sign-in store.

### Without Bungalow

The package does not depend on `@lostgradient/bungalow`, and every entry imports without it. A host that uses the integration installs it beside this package; without it, `import '@lostgradient/bungalow'` fails as a missing package, and an adapter built over no home throws an error that names it.

## Packing a local candidate

From the repository root, with a clean tree:

```sh
bun scripts/verify-agent-library-release.ts model-connections --pack 0.0.0-local.0
```

It builds from the commit, not from your tree. `git archive` exports `HEAD` into a temporary directory, `bun install --frozen-lockfile --ignore-scripts --prefer-offline` installs that copy's dependencies (from Bun's cache where it has them, from the registry otherwise), and that copy's release packer makes the archive, so no ignored or generated file of yours can reach it. The directory is removed when the build ends, fails or is interrupted by SIGINT or SIGTERM. The command then checks the archive, installs it into a Node consumer and a Bun consumer outside the repository, loads the root entry in workerd, and prints the version, the source SHA and the archive's sha512 integrity. Of the four published entries, workerd proves only the root; `./chatgpt-account`, `./credential-store` and `./sign-in-store` run on Node and Bun. The archive is written to `tmp/model-connections-candidate/`, or the directory `--outdir` names, and its receipt, `candidate.json`, only once every check has passed. It is a local artifact: nothing is published, tagged or uploaded. A tree with any change `git status` reports is still refused: the candidate is built from `HEAD`, so it would silently leave your uncommitted work out.

To check an archive again, against the receipt it was packed with, and optionally with the packed Bungalow and Hoard so the integration runs too:

```sh
bun scripts/verify-agent-library-release.ts model-connections <archive> [<bungalow archive> <hoard archive>] --receipt <candidate.json>
```

It refuses a removed export, a version other than the receipt's, bytes other than the receipt's and a receipt whose commit is not the tree's. Every archive it is given is scanned for a secret-shaped value, a workspace or catalog link, a file that should not ship and an import nothing resolves.

The credential exports of `@lostgradient/credentials` are checked from their archives: pack both, then verify, which also compiles and runs one allowed and one denied operation through `./outbound` on Node and Bun.

```sh
bun scripts/pack-agent-library-release.ts --package storage --version 0.0.0-local.0 --outdir tmp/credentials-candidate
bun scripts/pack-agent-library-release.ts --package credentials --version 0.0.0-local.0 --storage-version 0.0.0-local.0 --outdir tmp/credentials-candidate
bun scripts/verify-agent-library-release.ts credentials tmp/credentials-candidate/lostgradient-credentials-0.0.0-local.0.tgz tmp/credentials-candidate/lostgradient-storage-0.0.0-local.0.tgz
```

## Sign-in store and connection registry

`@lostgradient/model-connections/sign-in-store` is a second optional entry, outside the portable root, for a host that runs the ChatGPT account workflow of `@lostgradient/chatgpt-sign-in` over sealed records. It imports nothing from that package; it only holds the records the package reads.

`createSignInCredentialStore({ records, keys, workspaceId, ownerId, legacy?, now? })` has the `read`, `write`, `savePending` and `takePending` shape of the sign-in package's `CredentialStore` and seals each raw key under a fixed connection of the provider `chatgpt-sign-in`: `chatgpt-account` is `pointer`, `chatgpt-sign-in-host` is `host`, `eligibility-state` is `eligibility`, `chatgpt-plan-catalog` is `catalog`, and any other key (a client identifier) is `account-<key>`, so no client identifier can take a fixed name (`signInSlotOf`, `signInStoreKeyOf`). Every record is the sealed record of the previous section, so the sign-in package's `CredentialRecord` round-trips exactly. A pending sign-in stays in this process's memory.

`legacy` is `{ read, writerQuiesced? }`, where `read` is `createBungalowLegacyTextReader(home)`: the one reader of the application's older records, by secret name. Each slot gets its own legacy lookup under its raw key, made when the slot is first read, so the client record the old pointer names is found without being known ahead of time. Older bytes stay untouched until the first sealed write that supersedes them, and are then removed through `legacy.remove` when the host supplies it (`removeSupersededLegacy(rawKey)` retries a removal and reports its failure). Each slot is a separate compare-and-set, so an interrupted run leaves every slot on its older record or its new one; the first write over an older record keeps the `writerQuiesced` rule above.

`createConnectionRegistry({ store, workspaceId, ownerId, audience })` names the connections of a home with identifiers that are the same on every start. `connectionIdOf(workspaceId, ownerId, { provider, kind, reference })` is `connection-` and the first 32 hex characters of the sha256 of the JSON array `["model-connections.connection-id.v1", workspaceId, ownerId, provider, kind, reference]`: derived, never minted, so an interrupted or repeated registration cannot produce a second identifier. `ensure(source)` adds a source to the persisted registry (`{ "version": 1, "entries": [{ "id", "provider", "kind", "reference" }] }`, sealed under provider `connection-registry`) with one conditional write and retries a lost race. A home that cannot write returns the same identifier with `persisted: false`. `parseConnectionRegistry` reads own properties only and refuses a record with an extra, missing or empty field, an unknown kind, entries out of order or repeated, more than 256 entries, or an identifier its own fields do not derive; a record it refuses is replaced, because every entry derives again from its source, and a record of a newer version is never replaced. `remove(source)` takes a source out again with the same conditional write. `describe(connection, revision)` returns the validated descriptor, and `connectionForChoice(connections, 'provider/model')` maps a saved model choice to the one connection of its provider, so saved choices are never rewritten.

### What an older build sees

Interborough supplies `remove`. An older build of it, run over a home the newer one has opened, sees this:

- After an upgrade alone, everything it wrote: it is still signed in. The newer build adds sealed records and a connection registry beside the old ones and removes nothing.
- After a renewal, no record for the account: the renewed tokens are sealed, the older client record is removed, and the older build asks the person to sign in again rather than replaying a retired refresh token.
- After a sign-out, no record of the sign-in, so no token. A sign-out that cannot remove one reports a failure, and signing out again retries it.

A removed file is emptied, which the older build reads as absent, and a bound record is rebound to an empty version. Bungalow cannot delete a published secret version, so on a home whose records were bound through `secretBindings` the older sealed text stays in `.managed-secrets/versions/`. No build reads it through the home, but it is still on disk, sealed under the home's key.

### Testing

`@lostgradient/model-connections/credential-store/testing` exports `createFakeRecordStore(mode)`, an in-memory record store in `versioned`, `read-only` or `unversioned` mode (`FakeRecordStoreMode`; its `FakeRecordStore` also exposes `seed`, `writeCalls` and `texts`), and `runCredentialStoreConformance(subject)`, a plain async function that runs the same checks against any `SealedRecordStore` and returns `{ passed, failed }` (`CredentialStoreConformanceReport`, whose failures are `CredentialStoreConformanceFailure` values naming the check and never a value). A `CredentialStoreConformanceSubject` is the record store plus `seed` and `writeCalls`. Every subject is held to the read checks (a record under another owner's name, a wrong key, a truncated or damaged text, an unknown version and a contradictory binding read as unreadable). A writable, versioned subject is also held to the write guarantees, including two writers on one revision released together by a barrier; any other subject must refuse every write before its `write` is called. The tests run it against a versioned fake, a read-only fake, an unversioned fake, and a real throwaway local home through close and reopen.
