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

`@lostgradient/model-connections/testing` exports `exampleConnection`, `createFakeAuthority` and `createCountingCredentialReader`, whose `reads` list lets a test assert that a refusal read nothing. For admission it adds `exampleCapability`, `exampleSelection`, `exampleAdmissionSnapshot`, `exampleAdmissionRequest`, `createFakeAdmissionAuthority` and `createFakeFailureRecorder`, an in-memory host failure record. For discovery it adds `createFakeClock` (time moves only on `advance`), `exampleDiscoverySnapshot`, `createFakeDiscoveryAuthority` and `createFakeDiscoveryProvider`, whose `discover` calls park until the test calls `respond` or `fail`, so a test can replace, revoke or sign out mid-read and then complete the old response.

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
