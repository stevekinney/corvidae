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

## Running a suite inside workerd

`withWorker` drives a Worker from outside, through `dispatchFetch`. `runSuiteInWorkerd` goes the other way: the test code itself runs inside workerd, so it can use `cloudflare:workers`, hold Durable Object stubs and call bindings directly. It does the job of Cloudflare's Vitest plugin and stays on `bun test`.

A run takes two files. The _suite_ is an in-isolate module named `*.workerd-suite.ts`, written against `bun:test`. Its name keeps `bun test` from discovering it, because workerd runs it, not Bun. The _host_ is a `*.integration.test.ts` file, because it starts a process. The host calls `runSuiteInWorkerd` once at the top level, with top-level `await`.

```ts file=host.ts
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

await runSuiteInWorkerd({
  suite: new URL('./counter.workerd-suite.ts', import.meta.url).pathname,
  durableObjects: { COUNTER: 'Counter' },
  durableObjectClasses: { Counter: new URL('./counter.ts', import.meta.url).pathname },
});
```

The suite is ordinary `bun:test` code. It reads its bindings from `env` in `cloudflare:workers`.

```ts file=counter.workerd-suite.ts
import { beforeAll, describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

type CounterNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string): Promise<Response> };
};

describe('counter', () => {
  let stub: ReturnType<CounterNamespace['get']>;

  beforeAll(() => {
    const namespace = env['COUNTER'] as CounterNamespace;
    stub = namespace.get(namespace.idFromName('shared'));
  });

  test('counts the first request', async () => {
    const response = await stub.fetch('https://counter.test/');
    expect(await response.text()).toBe('1');
  });

  test('counts the second request on the same stub', async () => {
    const response = await stub.fetch('https://counter.test/');
    expect(await response.text()).toBe('2');
  });
});
```

`runSuiteInWorkerd` registers one host `bun:test` case for each in-isolate case, so `bun test` reports, filters and times them one by one. A case's name is its `describe` path joined by `>`, such as `counter > counts the first request`. Two cases with the same full name fail the host file and the error names the duplicate, and a suite that registers no cases fails it with the suite's path.

### Options

`runSuiteInWorkerd(options)` takes every `WorkerOptions` field except `entry` (`assets`, `durableObjects`, `d1Databases`, `r2Buckets`, `hyperdrives`, `outboundService` and `bindings`), plus three more:

- `suite`: the absolute path to the in-isolate test module. It must lie inside the working directory, because Miniflare resolves module paths against `process.cwd()`; a suite outside it fails with an error that says so.
- `modules`: a map from a module specifier to an absolute path. The bundler resolves an import written exactly as the specifier to that path instead, so a suite can run against a substitute for a module that does not load under workerd.
- `durableObjectClasses`: a map from a class name to the absolute path of a module that exports a class of that name. The generated entry re-exports each class, which is how a Durable Object binding in `durableObjects` finds its class.

A call allows one `runSuiteInWorkerd` per host file, and a second call in the same file throws. The call starts one Miniflare instance and disposes it after the file's last case. It also disposes it when listing fails. The binding name `__WORKERD_TESTING_RUNNER` is reserved for the runner Durable Object, and a `durableObjects` entry that uses it is refused.

### The runner Durable Object

The bundler resolves `bun:test` to an in-isolate stand-in and bundles the suite with a generated entry. The entry keeps a reference to the suite module, so a suite inside a package that declares `"sideEffects": false` is not tree-shaken into registering no cases. The entry exports a Worker whose `fetch` forwards to one runner Durable Object, `WorkerdTestingRunner`. The object answers `/__list` with every case and its `describe` path, `/__run?id=` with one case's outcome as JSON (`{ ok: true }`, or `{ ok: false, name, message, stack }`), and `/__finish` with the `afterAll` hooks that have not run yet. The host fetches the list while it loads, then each case's body fetches its own outcome and rebuilds the `Error` on a failure.

Every case runs inside that one object, not in a request of its own. workerd refuses to reuse I/O across requests, so a stub or a `Storage` opened in `beforeAll` would otherwise throw `Cannot perform I/O on behalf of a different request` in a later case. Inside the object it keeps working.

The runner adds no deadline. A case that never settles leaves its host case pending, and `bun test`'s own per-test timeout reports it under its own name. The host then disposes workerd without waiting on that case.

### The `bun:test` stand-in

The stand-in exports `describe`, `it`, `test`, `expect`, `beforeAll`, `afterAll`, `beforeEach`, `afterEach`, `spyOn` and `mock`. Hooks run in `bun test`'s order: `beforeAll` runs outer scope first, just before the scope's first case; `beforeEach` runs outer scope first; `afterEach` runs inner scope first; hooks in one scope run in the order they were declared; and `afterAll` runs after the last case of its scope that runs. Under a name filter, that's before the first selected case outside the scope, so a later group never sees an earlier group's state left behind. Cases must run in registration order: a case that reaches the runner after its group has finished fails and says so, so `bun test --randomize` is refused rather than quietly running a case after its cleanup. `expect` is Jest's `expect` package, and `spyOn` and `mock` come from `jest-mock`.

Jest's `expect` has a larger surface than Bun's, and these matchers are supported and tested, each with a passing and a failing case: `toBe`, `toEqual`, `toStrictEqual`, `toContain`, `toHaveLength`, `toBeNull`, `toBeDefined`, `toBeUndefined`, `toBeTruthy`, `toBeFalsy`, `toMatchObject`, `toThrow` and `.not`. The repository's promise-assertion guard bans the `.rejects` and `.resolves` modifiers, so a suite tests a rejection with `try`/`catch` and an assertion on the caught error. A failing matcher reaches the host with Jest's diff in its message, and its stack names the suite's source file and line, because the bundle carries an inline source map that the host applies. `toMatchSnapshot` and the other snapshot matchers fail their case with an error that names them.

Anything else is refused rather than quietly ignored. Importing a `bun:test` member the stand-in lacks fails the bundle, and the error names the member. `describe.each`, `test.each`, `test.skip`, `test.only`, `test.todo` and the other modifiers throw when the suite loads, naming the modifier, so a suite never reports green with a case silently missing. A `describe` callback that returns a promise fails the suite as it loads, because cases registered after its first `await` would land in the parent scope. `expect.assertions` and `expect.hasAssertions` fail their case, because nothing checks the count they set.

`jest` is among the refused members. While tracing which module asks the bundler for a `jest` export from `bun:test`, the importer turned out to be `testing/testing/src/fake-timers.ts`, the fake-timer helpers of `@lostgradient/testing`, which a suite reaches through the durability suites in the `@lostgradient/storage/testing` barrel. The stand-in leaves `jest` out on purpose: Bun's fake timers have no counterpart under workerd, and an empty `jest` export would let a suite bundle and then fail at its first `jest.useFakeTimers()` call with a worse error. A suite that reaches that module fails to bundle naming `jest`; import the specific modules it needs, such as `storage-contract.ts`, or replace the module through `modules`.
