# `@lostgradient/workerd-testing`

## Workspace usage

Name it in `devDependencies` as `@lostgradient/workerd-testing`.

`withWorker` bundles a Worker entry with Bun using the `workerd`, `worker`, and `browser` conditions, then runs it in Miniflare's workerd runtime. The helper uses the shared `WORKERD_COMPATIBILITY_DATE` and enables `nodejs_compat` for every Worker.

```ts
await withWorker(
  { entry: new URL('./worker.ts', import.meta.url).pathname, d1Databases: ['DB'] },
  async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://example.test/');
  },
);
```

Run `bun test` from the project root: the Worker entry file must sit inside the working directory. Miniflare resolves its module path against `process.cwd()`, so an entry outside it (or a run started from a subdirectory) fails with `ERR_RUNTIME_FAILURE` and "can't use \"..\" to break out of starting directory".

Pass `durableObjects` to name Durable Object classes, `assets` to bind a static-assets directory as `ASSETS`, `r2Buckets` to bind named R2 buckets, `hyperdrives` to bind each Hyperdrive name to a PostgreSQL connection string, and `outboundService` to stub outbound fetches. The callback also receives D1, R2, and Durable Object binding accessors. A library adds a `*.integration.test.ts` suite that imports its Worker-facing export, exercises it through `withWorker`, and runs it from its `test:slow` script.

A `durableObjects` value is either a class name or `{ className, useSQLite: true }`. Use the object form for a SQLite-backed class: `ctx.storage.sql` fails with "SQL is not enabled for this Durable Object class" otherwise.

```ts
durableObjects: { CLAIMS: { className: 'Claims', useSQLite: true }, COUNTER: 'Counter' },
```

The bundler leaves `cloudflare:*` imports external, so workerd resolves them at runtime. A Worker can import `DurableObject` or `WorkerEntrypoint` from `cloudflare:workers` and expose RPC methods on its Durable Object classes.

Pass `bindings` to give the Worker plain-text variables, the equivalent of `vars` in a `wrangler.jsonc`. Each key becomes a string on the Worker's `env`, so the code under test reads `env.PUBLIC_ORIGIN` exactly as it does in production. Values are strings only; secrets and JSON values are not supported.

```ts
await withWorker(
  {
    entry: new URL('./worker.ts', import.meta.url).pathname,
    bindings: { PUBLIC_ORIGIN: 'https://example.test' },
  },
  async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://example.test/');
  },
);
```
