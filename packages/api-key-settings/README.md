# API key settings

`@lostgradient/api-key-settings/backchannel` exposes API key management operations and a Fetch handler. Supply the existing Credentials API key service, a session authenticator, current manager and target policy, row actions, an overlap cutoff, a public origin, and a browser write guard. Policies must use current authority for each invocation; service credentials are not management actors.

The key service must come from `@lostgradient/credentials` 0.8.0 or later, because revoke and rotate look up one key with its `find`. Update both packages together; the handler throws at setup when `find` is missing.

`api.keys.list` carries each key's `lastUsedAt` from the Credentials service, in epoch milliseconds, and omits it when the key has never been used. The standard page shows it as "Last used", with "Never" when it is absent. The value is written at most once a minute, so it can trail the latest request.

`targets` returns what the caller may issue keys for: a `subject`, the `scopes` a key may have, and an optional `label`. Give every target a `label` people can read. The page shows it in place of the subject, and adds the subject when two targets would read the same. A label of only spaces counts as none. Name each subject once: of two targets with the same subject, the first counts. A target with an empty subject is left out.

`api.keys.issue` gives a key only scopes that `targets` offers the caller for that subject, so return there what this caller may give, not everything the target can do. `api.keys.rotate` keeps the scopes the old key has, even where `targets` offers the caller fewer. To refuse such a rotation, refuse it in the key service's `authorizeManagement`, which is asked with the action `rotate` twice, first with no scopes and then with the key's, or leave `rotate` out of `allowedActions` for that key.

`api.keys.issue` refuses a key without a scope, or with an `expiresAt` later than a date can hold, with `InvalidParams`, and stores a scope that is sent twice once. `api.keys.rotate` answers `Conflict` for a key that was rotated before or no longer works, and changes nothing.

A caller who isn't signed in gets `Unauthorized`, or whatever response `authenticateSession` returns. A call a signed-in caller may not make answers with the `Forbidden` fault, whether a policy, a row action or the key service refused it. A policy refuses with its own answer, such as `false` from `currentManager`, or by throwing `new Error('Forbidden')`. Any other error is a failure, not a refusal. A key that doesn't exist gets the same answer as a key the caller may not manage. A write that `guardWrite` refuses is a plain HTTP 403. The page tells a refusal from a lost response by `error.data.weftCode`, so a transport of your own must throw errors that keep the server's `data`, as `httpJsonRpcTransport` does.

Mount the handler at `/key-admin/jsonrpc`. Its responses are private and non-cacheable. If composing the operations into another catalog, the host must apply the same session admission, origin and write-guard checks and response cache policy.

For an explicitly trusted local operator without an `Origin` header, supply `guardTrustedOperatorWrite` to verify that operator at the request boundary. The handler never infers that trust from a loopback address.

`@lostgradient/api-key-settings/svelte` exports the scoped provider and generated read and command bindings. Keep the provider mounted across route changes, and supply a distinct scope whenever the actor, workspace, or membership authority changes. The optional `@lostgradient/api-key-settings/ui` entry renders the standard page and requires Cinder; headless bindings do not import it. Issue and rotate return secrets only to the submitting caller.

The page lists each key with its state in words (active, retiring, expired or revoked), its permissions, its expiry and its last use. Rotate shows only for an active key, and both Rotate and Revoke ask before they send anything. A new secret is shown once, in a panel above the list. Issue and Rotate wait until that panel is closed, and closing it discards the secret. The page lays itself out by the width it is given, up to 80rem.

Commands are never replayed automatically. If a response is lost, the outcome is uncertain; the page reads metadata once so the operator can reconcile before another attempt. When that read fails too, the page sends no more of that command until the list has loaded and the operator could check it.

## Workspace usage

Declare `"@lostgradient/api-key-settings": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install`. The optional `@lostgradient/cinder` peer is the only dependency the `./ui` entry adds.
