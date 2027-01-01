# API key settings

`@lostgradient/api-key-settings/backchannel` exposes API key management operations and a Fetch handler. Supply the existing Credentials API key service, a session authenticator, current manager and target policy, row actions, an overlap cutoff, a public origin, and a browser write guard. Policies must use current authority for each invocation; service credentials are not management actors.

The key service must come from `@lostgradient/credentials` 0.8.0 or later, because revoke and rotate look up one key with its `find`. Update both packages together; the handler throws at setup when `find` is missing.

`api.keys.list` carries each key's `lastUsedAt` from the Credentials service, in epoch milliseconds, and omits it when the key has never been used. The standard page shows it as "Last used", with "Never used" when it is absent. The value is written at most once a minute, so it can trail the latest request.

Mount the handler at `/key-admin/jsonrpc`. Its responses are private and non-cacheable. If composing the operations into another catalog, the host must apply the same session admission, origin and write-guard checks and response cache policy.

For an explicitly trusted local operator without an `Origin` header, supply `guardTrustedOperatorWrite` to verify that operator at the request boundary. The handler never infers that trust from a loopback address.

`@lostgradient/api-key-settings/svelte` exports the scoped provider and generated read and command bindings. Keep the provider mounted across route changes, and supply a distinct scope whenever the actor, workspace, or membership authority changes. The optional `@lostgradient/api-key-settings/ui` entry renders the standard page and requires Cinder; headless bindings do not import it. Issue and rotate return secrets only to the submitting caller. Copy the secret before dismissing it.

Commands are never replayed automatically. If a response is lost, the outcome is uncertain; the page reads metadata once so the operator can reconcile before another attempt.

## Workspace usage

Declare `"@lostgradient/api-key-settings": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install`. The optional `@lostgradient/cinder` peer is the only dependency the `./ui` entry adds.
