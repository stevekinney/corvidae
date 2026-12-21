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

## Testing

`@lostgradient/model-connections/testing` exports `exampleConnection`, `createFakeAuthority` and `createCountingCredentialReader`, whose `reads` list lets a test assert that a refusal read nothing.
