# Protected MCP HTTP

`@lostgradient/mcp/http` wraps a Fetch dispatcher with protected-resource discovery and bearer admission. Configure a canonical HTTPS origin, resource path, external issuer, advertised scopes, a verifier, and a current-principal resolver. The verifier must authenticate the token using the issuer's keys or authenticated introspection and return its issuer, audience, subject, scopes, and expiration in Unix milliseconds. The principal resolver must consult current membership and return its delegable scopes. The handler checks the configured issuer, audience, and expiration and does not accept cookies or API keys as bearer credentials.

The dispatcher receives the verified grant. Immediately before invoking an operation, await `context.requireScopes(requiredScopes)` and return `decision.response` when `decision.ok` is false. When it succeeds, use `decision.principal` for that operation. The decision resolves current membership and refuses canceled requests; a missing scope produces an upgrade challenge only when the principal can delegate it. The dispatcher owns operation authorization and must propagate the request's cancellation signal to its work. Response streams are cancelled on client cancellation and their chunks are released only while the token and membership remain current. Public discovery URLs always use the configured origin, never forwarded host headers. `allowedOrigins` admits browser origins; by default no browser origin is admitted. `maximumRequestBytes` bounds request bodies and defaults to one mebibyte.

`@lostgradient/mcp/oauth` supplies `hostedOAuth` and an `OAuthStore`. Supply the issuer and resource URLs, scope descriptions, explicit starting scopes, storage, and application functions for the browser session, sign-in, and current membership. Mount the returned Fetch handler at the issuer and pass its `verifyAccessToken` to the protected HTTP handler. Each consent creates its own grant, and the verifier checks current membership before admitting a token. Store credentials only in the issuer; never put browser cookies, client secrets, or verifiers in application logs.

The `./oauth` entry also runs on Cloudflare Workers with the `nodejs_compat` compatibility flag. Client-ID metadata documents require a DNS lookup before their URL is fetched; Workers must provide that lookup through `clientMetadataDocumentFetch.lookupImpl` (for example, with DNS over HTTPS). The issuer validates every returned address before making the HTTPS request, so the supplied resolver must return the complete address set.

`@lostgradient/mcp/oauth/postgres` supplies `createPostgresOAuthStores`, backed by the existing PostgreSQL storage adapter. That entry is the only one that needs `@lostgradient/storage-postgres` and `pg`; both are optional peer dependencies, so a consumer of `./oauth` alone (a Worker, for one) installs neither. Point each instance at the same primary and table and dispose the returned store when the host stops. Run `bun run --cwd packages/mcp test:oauth:postgres` with a loopback PostgreSQL URL in `WEFT_TEST_POSTGRES_URL`, or with `initdb` and `pg_ctl` on `PATH`, to exercise the live cross-instance contract.

The same entry provides `createPostgresGrantRevocationChannel`. Pass its `publish` callback to the hosted issuer as `notifyGrantRevoked` and its `subscribe` callback to the protected HTTP handler as `subscribeGrantRevocation`. Dispose the channel on shutdown. A lost notification cannot release private output because the handler rechecks the durable grant before each chunk.

## Hosted connector probes

These independent probes exercise a public deployment before you test a Claude or ChatGPT connector. Set `MCP_PUBLIC_ORIGIN` to the canonical HTTPS origin, `MCP_RESOURCE_PATH` to the absolute MCP mount path, and `MCP_READ_SCOPE` and `MCP_WRITE_SCOPE` to the deployment's scope names. For the OAuth probe, set `MCP_IDENTITY_ORIGIN` to the expected browser identity provider origin. Run the commands from `packages/mcp`.

```bash
bun run test:deployed-smoke -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE"
bun run test:connector:inspector -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE"
bun run test:deployed-oauth -- "$MCP_PUBLIC_ORIGIN" "$MCP_RESOURCE_PATH" "$MCP_READ_SCOPE" "$MCP_WRITE_SCOPE" --identity-origin "$MCP_IDENTITY_ORIGIN"
```

The smoke probe checks public DNS, TLS, discovery, audience, scopes, and the unauthenticated challenge. Inspector runs the pinned Inspector CLI without stored authorization and prints its interactive continuation. The OAuth probe dynamically registers a public client, checks an invalid grant and the redirect to the expected identity provider, then listens on loopback while the operator signs in and approves consent. It exchanges the code, initializes MCP, and revokes the token without printing it. Each invocation creates a persistent registered client. Pass `--prepare-only` to stop before interactive sign-in, then rerun without that flag to complete it. Use a test identity and confirm the selected consent subject before approving.

For hosted Claude and ChatGPT acceptance, sign in, call the tools, test permission changes, and revoke access in each real client against each deployed resource.
