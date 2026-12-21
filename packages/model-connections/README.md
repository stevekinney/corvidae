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

`createProviderAdmission({ authority, admission, readCredential })` composes the resolver with provider eligibility and an explicit billing choice. `admit(connection, request)` returns one auditable `AdmissionRecord` (outcome, reason, connection, mode, billing, workload, environment, selection) and, on success, the resolver's handle. The record's mode and billing come from the canonical descriptor, never from the request, and no record or error carries a credential or a provider's message.

The host supplies an `AdmissionAuthority` whose snapshot holds the provider's `ProviderCapability` (a declaration with provenance, allowed deployments, interactive or unattended workloads, required grants, billing sources and modes), the environment and the workload (whether a person is present) the host itself confirms, the principal's grants, a principal restriction and an installation restriction, the current `BillingSelection`, the connection's current account and the host's `generation` counter. A selection carries the `generation` the host assigned when the person made the choice. The request's workload, environment, mode, billing and selection are claims, each checked against that snapshot, and the record reports the host-confirmed workload and environment, never the claim.

Admission refuses, with a reason and before any credential read, a missing declaration or one without provenance, a missing or mismatched selection, a claimed mode or billing that differs from the descriptor, a replaced account, a claimed environment the host does not confirm (a Worker claiming SaaS), a wildcard or empty grant, a missing required grant, an unsupported deployment, workload, billing source or mode, a restriction a principal or installation holds, and a restriction that names a value outside the provider's own declaration (a widening is refused, not clipped). It judges again immediately before the credential read and a last time after the resolver returns, with no await between that judgement and the returned handle, so revoking authority or replacing an account during a lookup or the read discards the credential.

`dispatch(connection, request, run)` admits, runs one call with the handle and maps anything it throws to a stable `ProviderFailureCode` (`reauthorize`, `runtime-unavailable`, `account-changed`, `operation-denied`, `quota-exhausted`, `transient` or `uncertain-completion`); anything unrecognized is an uncertain completion and its message is never read. Every failure spends every selection in its scope (the same principal and workspace) that existed when it happened: the scope closes at once, reads the host's current `generation`, and admits only a selection with a higher generation. A retry, or a switch to another billing source, therefore needs a new explicit `BillingSelection` made after the failure, and a key selection made before a plan failure is refused without a credential read. If the host cannot answer the generation lookup, the scope stays closed for the life of the admission object. Admission never tries another connection itself. The package persists nothing; a host that must survive a restart records the returned failure against its own selections.

`parseBillingSelection` and `parseProviderCapability` parse stored records and never echo a rejected value. Hosts such as the Codex host in Interborough and `@lostgradient/operative-openai`, which already refuses a key and a plan token together, keep their own checks until they adopt this entry point.

## Testing

`@lostgradient/model-connections/testing` exports `exampleConnection`, `createFakeAuthority` and `createCountingCredentialReader`, whose `reads` list lets a test assert that a refusal read nothing. For admission it adds `exampleCapability`, `exampleSelection`, `exampleAdmissionSnapshot`, `exampleAdmissionRequest` and `createFakeAdmissionAuthority`.
