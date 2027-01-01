# Migration

## 0.3.0

Update `@lostgradient/api-key-settings` to 0.3.0 and `@lostgradient/credentials` to 0.8.0 or later together, in the application that creates the key service. Revoke and rotate call `find` on the service your host passes as `keys`, and Credentials has it from 0.8.0.

`createApiKeyManagementHandler` throws when that service has no `find`, so an older Credentials shows at startup. If you serve `apiKeyManagementOperations` from a catalog of your own, nothing checks this for you: with an older Credentials, a revoke answers with an error and the key stays valid.

## First release

This is the first API key settings package. Applications that previously composed their own management interface may use its Backchannel operations and generated bindings, or keep their existing interface while adopting the optional page separately.
