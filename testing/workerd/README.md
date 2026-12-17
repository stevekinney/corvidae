# `@lostgradient/workerd-testing`

## Workspace usage

Name it in `devDependencies` as `@lostgradient/workerd-testing`.

`withWorker` bundles a Worker entry with Bun using the `workerd`, `worker`, and `browser` conditions, then runs it in Miniflare's workerd runtime. The helper uses the shared `WORKERD_COMPATIBILITY_DATE` and enables `nodejs_compat` for every Worker.

```ts
import { withWorker } from '@lostgradient/workerd-testing';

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
import type { WorkerOptions } from '@lostgradient/workerd-testing';

const durableObjects: WorkerOptions['durableObjects'] = {
  CLAIMS: { className: 'Claims', useSQLite: true },
  COUNTER: 'Counter',
};
```

The bundler leaves `cloudflare:*` imports external, so workerd resolves them at runtime. A Worker can import `DurableObject` or `WorkerEntrypoint` from `cloudflare:workers` and expose RPC methods on its Durable Object classes.

Pass `bindings` to give the Worker plain-text variables, the equivalent of `vars` in a `wrangler.jsonc`. Each key becomes a string on the Worker's `env`, so the code under test reads `env.PUBLIC_ORIGIN` exactly as it does in production. Values are strings only; secrets and JSON values are not supported.

```ts
import { withWorker } from '@lostgradient/workerd-testing';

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

## Reading what the Worker logs

The Worker's `console` calls run inside workerd, so a spy on `console` in the test sees none of them. The bindings of `withWorker` and the worker that `startWorker` returns have `logs()` and `clearLogs()` instead. `logs()` returns a new array of `WorkerLogEntry`, `{ level: string; message: string }`, in arrival order, and `clearLogs()` empties it. Later output is captured as before. Each entry is also printed by the test process, `warn` and `error` through `console.error` and every other level through `console.log`.

`console.log`, `console.info`, `console.warn`, `console.error` and `console.debug` give the levels `log`, `info`, `warn`, `error` and `debug`. A message with a newline is one entry, and so is an `Error` with its stack. Order across levels is not promised.

**A line may arrive after its response.** Wait for the line you expect. A test that asserts a value was never logged first waits for a sentinel line that the Worker logs last, or it can pass before the value arrives.

```ts file=worker-logs.integration.test.ts
import { expect, test } from 'bun:test';

import { withWorker, type WorkerLogEntry } from '@lostgradient/workerd-testing';

test('never logs the device code', async () => {
  await withWorker(
    { entry: new URL('./worker.ts', import.meta.url).pathname },
    async ({ dispatchFetch, logs }) => {
      // The Worker logs "approval finished" after everything else it logs for this request.
      await dispatchFetch('https://example.test/approve?code=ABCD-1234');
      const arrived = (entries: readonly WorkerLogEntry[]) =>
        entries.some(({ message }) => message === 'approval finished');
      while (!arrived(logs())) await Bun.sleep(10);

      expect(logs().some(({ message }) => message.includes('ABCD-1234'))).toBe(false);
    },
  );
});
```

Some output produces no entry, so its absence proves nothing:

- `console.trace`, `console.table`, `console.dir` and `console.assert`.
- A thrown error and an unhandled rejection.
- A message containing `took recursive isolate lock`, `Not symbolizing stack traces` or a hexadecimal `stack:` run, and an `info` or `error` message containing `CODE_MOVED for unknown code block`. Miniflare drops these, together with anything else in the same message.
- A line from workerd that is valid JSON but not a log record. A line that is not valid JSON arrives with the level `log`.

The entries are held in memory, with no size cap. They survive a restart of workerd and live as long as the worker: `dispose()` drops them, so read them first. The worker that `runSuiteInWorkerd` starts captures and prints output too, but exposes no accessor.

## Evicting a Durable Object from the host

The bindings of `withWorker` and the worker that `startWorker` returns have `evictDurableObject(binding, object, options?)`. `binding` is a key of `durableObjects` (from the option or a `wrangler` file), and `object` is `{ name }`, as given to `idFromName`, or `{ id }`, an id string. The object's instance is dropped: its memory is lost, `ctx.storage` survives, and the next event builds a new instance. The class needs no instrumentation.

`options.webSockets` says what happens to the object's hibernatable sockets, the ones it took with `ctx.acceptWebSocket`:

- `'hibernate'`, the default, keeps them open. A message sent afterwards reaches `webSocketMessage` on the new instance.
- `'close'` closes them, and the client sees code 1006.

```ts file=eviction.integration.test.ts
import { expect, test } from 'bun:test';

import { withWorker } from '@lostgradient/workerd-testing';

test('a listener survives eviction', async () => {
  await withWorker(
    { entry: new URL('./room.ts', import.meta.url).pathname, durableObjects: { ROOM: 'Room' } },
    async ({ dispatchFetch, evictDurableObject }) => {
      const response = await dispatchFetch('https://example.test/lobby', {
        headers: { upgrade: 'websocket' },
      });
      const socket = response.webSocket!;
      const reply = () =>
        new Promise((resolve) =>
          socket.addEventListener('message', ({ data }) => resolve(data), { once: true }),
        );
      socket.accept();

      await evictDurableObject('ROOM', { name: 'lobby' });

      const answered = reply();
      socket.send('still there?');
      expect(await answered).toBe('yes');
    },
  );
});
```

The call rejects in these cases:

- `binding` is not a Durable Object binding: a `TypeError`.
- `object` has no string `id` or `name`: a `TypeError`. An `id` that is `undefined` counts as absent, so `{ name, id: undefined }` evicts the object named `name`. When both are strings, `id` wins.
- The object is not running, because it was never started, was already evicted, or hibernated on its own. workerd does that to an idle object after some seconds, so evict right after the last exchange with it.
- The instance stays busy. The call waits for it to become idle, so a short in-flight request only delays it. A request, timer or non-hibernatable socket (one taken with `accept()`) that outlasts the wait, about 30 seconds for a single call, makes it reject, and `webSockets: 'close'` does not help.

This is not the `evictDurableObject(stub)` of `@lostgradient/workerd-testing/runtime`, which runs inside a suite and [aborts the object](#the-helpers). An abort closes hibernatable sockets (1006) and breaks existing stubs, but it does not wait for the object to become idle.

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

`runSuiteInWorkerd(options)` takes every `WorkerOptions` field except `entry` (`assets`, `durableObjects`, `d1Databases`, `r2Buckets`, `hyperdrives`, `outboundService`, `bindings`, and the binding options in [Binding options](#binding-options)), plus three more:

- `suite`: the absolute path to the in-isolate test module. It must lie inside the working directory, because Miniflare resolves module paths against `process.cwd()`; a suite outside it fails with an error that says so.
- `modules`: a map from a module specifier to an absolute path. The bundler resolves an import written exactly as the specifier to that path instead, so a suite can run against a substitute for a module that does not load under workerd.
- `durableObjectClasses`: a map from a class name to the absolute path of a module that exports a class of that name. The generated entry re-exports each class, which is how a Durable Object binding in `durableObjects` finds its class.

A call allows one `runSuiteInWorkerd` per host file, and a second call in the same file throws. The call starts one Miniflare instance and disposes it after the file's last case. It also disposes it when listing fails. The binding name `__WORKERD_TESTING_RUNNER` is reserved for the runner Durable Object, and the name `x-workerd-testing-callback` is reserved for the callback header described below. A binding of any kind (`durableObjects`, `d1Databases`, `r2Buckets`, `hyperdrives`, `bindings`, `kvNamespaces`, `queueProducers` or `serviceBindings`, whether it comes from an option or a `wrangler` file) that uses either name fails `runSuiteInWorkerd` with an error that names it.

### The runner Durable Object

The bundler resolves `bun:test` to an in-isolate stand-in and bundles the suite with a generated entry. The entry keeps a reference to the suite module, so a suite inside a package that declares `"sideEffects": false` is not tree-shaken into registering no cases. The entry exports a Worker whose `fetch` forwards to one runner Durable Object, `WorkerdTestingRunner`. The object answers `/__list` with every case and its `describe` path, `/__run?id=` with one case's outcome as JSON (`{ ok: true }`, or `{ ok: false, name, message, stack }`), and `/__finish` with the `afterAll` hooks that have not run yet. The host fetches the list while it loads, then each case's body fetches its own outcome and rebuilds the `Error` on a failure.

Every case runs inside that one object, not in a request of its own. workerd refuses to reuse I/O across requests, so a stub or a `Storage` opened in `beforeAll` would otherwise throw `Cannot perform I/O on behalf of a different request` in a later case. Inside the object it keeps working.

The runner adds no deadline. A case that never settles leaves its host case pending, and `bun test`'s own per-test timeout reports it under its own name. The host then disposes workerd without waiting on that case.

### The `bun:test` stand-in

The stand-in exports `describe`, `it`, `test`, `expect`, `beforeAll`, `afterAll`, `beforeEach`, `afterEach`, `spyOn` and `mock`. Hooks run in `bun test`'s order: `beforeAll` runs outer scope first, just before the scope's first case; `beforeEach` runs outer scope first; `afterEach` runs inner scope first; hooks in one scope run in the order they were declared; and `afterAll` runs after the last case of its scope that runs. Under a name filter, that's before the first selected case outside the scope, so a later group never sees an earlier group's state left behind. Cases must run in registration order: a case that reaches the runner after its group has finished fails and says so, so `bun test --randomize` is refused rather than quietly running a case after its cleanup. `expect` is Jest's `expect` package, and `spyOn` and `mock` come from `jest-mock`.

Jest's `expect` has a larger surface than Bun's, and these matchers are supported and tested, each with a passing and a failing case: `toBe`, `toEqual`, `toStrictEqual`, `toContain`, `toHaveLength`, `toBeNull`, `toBeDefined`, `toBeUndefined`, `toBeTruthy`, `toBeFalsy`, `toMatchObject`, `toThrow` and `.not`. The repository's promise-assertion guard bans the `.rejects` and `.resolves` modifiers, so a suite tests a rejection with `try`/`catch` and an assertion on the caught error. A failing matcher reaches the host with Jest's diff in its message, and its stack names the suite's source file and line, because the bundle carries an inline source map that the host applies. `toMatchSnapshot` and the other snapshot matchers fail their case with an error that names them.

Anything else is refused rather than quietly ignored. Importing a `bun:test` member the stand-in lacks fails the bundle, and the error names the member. `describe.each`, `test.each`, `test.skip`, `test.only`, `test.todo` and the other modifiers throw when the suite loads, naming the modifier, so a suite never reports green with a case silently missing. A `describe` callback that returns a promise fails the suite as it loads, because cases registered after its first `await` would land in the parent scope. `expect.assertions` and `expect.hasAssertions` fail their case, because nothing checks the count they set.

`jest` is among the refused members. While tracing which module asks the bundler for a `jest` export from `bun:test`, the importer turned out to be `testing/testing/src/fake-timers.ts`, the fake-timer helpers of `@lostgradient/testing`, which a suite reaches through the durability suites in the `@lostgradient/storage/testing` barrel. The stand-in leaves `jest` out on purpose: Bun's fake timers have no counterpart under workerd, and an empty `jest` export would let a suite bundle and then fail at its first `jest.useFakeTimers()` call with a worse error. A suite that reaches that module fails to bundle naming `jest`; import the specific modules it needs, such as `storage-contract.ts`, or replace the module through `modules`.

## Binding options

`withWorker` and `runSuiteInWorkerd` take these options beside the ones above. Each is Miniflare's own option, in a smaller shape.

- `kvNamespaces`: a list of KV namespace binding names. The callback of `withWorker` receives `getKVNamespace(binding)`.
- `queueProducers`: a map from a binding name to a queue name, or to `{ queueName, deliveryDelay }`.
- `queueConsumers`: the queues the Worker's `queue` handler consumes, as a list of names or as a map from a queue name to `{ maxBatchSize, maxBatchTimeout, maxRetries, deadLetterQueue, retryDelay }`. A message sent through a producer reaches the handler. Set `maxBatchTimeout: 0` in a test, or the handler waits for the batch to fill or for Miniflare's default timeout. Under `withWorker` the handler is the entry's own. Under `runSuiteInWorkerd` the generated entry exports a `queue` handler that hands each batch to the suite's: a `queue` function the suite module exports, or a `queue` method on its default export, as a Worker module defines one. Setting `queueConsumers` when the suite defines neither fails `runSuiteInWorkerd` with an error that names the option. To call a handler yourself in a suite instead, build the batch with `createMessageBatch`.
- `auxiliaryWorkers`: a map from a Worker name to `{ entry, bindings? }`. Each entry is bundled the same way as the suite, including the `modules` substitutions, and its bindings are plain-text variables. The name `test-worker` is the main Worker's.
- `serviceBindings`: a map from a binding name to the name of a Worker (a key of `auxiliaryWorkers`), or to `{ name, entrypoint }`. This is how the main Worker reaches an auxiliary one.
- `compatibilityFlags`: more flags than the always-on `nodejs_compat`.
- `exactCompatibilityFlags` (`withWorker` and `startWorker` only: the runner of `runSuiteInWorkerd` always needs `nodejs_compat`): when `true`, the Worker runs with exactly `compatibilityFlags` and no `nodejs_compat` default, and the bundle gets no `require` banner (it imports `node:module`, which only `nodejs_compat` provides). Use it for a Worker whose deployment declares its own flags, so a flag the code needs and the deployment lacks fails the test. From the compatibility date 2026-08-04 workerd turns `nodejs_compat` on by default, so on a later date a Worker that lacks that one flag still runs.
- `compatibilityDate`: the date the Worker runs on, instead of `WORKERD_COMPATIBILITY_DATE`. The installed workerd refuses a date past its own build.
- `wrangler`: the absolute path to a `wrangler.jsonc` or `wrangler.json`. See [Using a wrangler file](#using-a-wrangler-file).

```ts file=binding-options.integration.test.ts
import { withWorker } from '@lostgradient/workerd-testing';

await withWorker(
  {
    entry: new URL('./worker.ts', import.meta.url).pathname,
    kvNamespaces: ['KV'],
    queueProducers: { JOBS: 'jobs' },
    queueConsumers: { jobs: { maxBatchSize: 1, maxBatchTimeout: 0 } },
    serviceBindings: { MAILER: 'mailer' },
    auxiliaryWorkers: {
      mailer: {
        entry: new URL('./mailer.ts', import.meta.url).pathname,
        bindings: { FROM: 'test@example.com' },
      },
    },
  },
  async ({ dispatchFetch, getKVNamespace }) => {
    await dispatchFetch('https://example.test/enqueue');
    const namespace = await getKVNamespace('KV');
  },
);
```

## Driving handlers

A Worker's `scheduled` and `queue` handlers take arguments the runtime builds. The helpers exported from `@lostgradient/workerd-testing/runtime` build them in a suite, so a handler is tested the same way as its `fetch`. Their names follow `cloudflare:test` in `@cloudflare/vitest-plugin`.

- `createExecutionContext()` returns an `ExecutionContext` whose `waitUntil` records its promises. `waitOnExecutionContext(context)` waits for all of them, including ones that a waited-on promise registered, and rejects with the first rejection. It refuses a context that `createExecutionContext` did not build.
- `createScheduledController({ scheduledTime, cron })` returns a `ScheduledController`. `scheduledTime` is a `Date` or a number of milliseconds and defaults to now, and `cron` defaults to `''`.
- `createMessageBatch(queue, messages)` returns a `MessageBatch` of `{ id, timestamp, body, attempts? }` messages. `attempts` defaults to 1.
- `getQueueResult(batch, context)` waits on the context, then resolves to workerd's queue result: `{ outcome, ackAll, retryBatch: { retry, delaySeconds? }, explicitAcks, retryMessages: { msgId, delaySeconds? }[] }`. `explicitAcks` lists the messages the handler called `ack()` on, `retryMessages` those it called `retry()` on, and a message in neither list is one the handler left alone, which workerd acks when the handler returns. `outcome` is always `'ok'`: a handler that throws rejects the call that ran it.

```ts file=handlers.workerd-suite.ts
import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  createExecutionContext,
  createMessageBatch,
  getQueueResult,
} from '@lostgradient/workerd-testing/runtime';

// The Worker under test, imported from its module: its default export has a `queue` handler.
declare const worker: {
  queue(batch: unknown, environment: unknown, context: unknown): Promise<void>;
};

test('a queue handler acks one message and retries another', async () => {
  const context = createExecutionContext();
  const batch = createMessageBatch('jobs', [
    { id: 'first', timestamp: new Date(), body: 'ack' },
    { id: 'second', timestamp: new Date(), body: 'retry' },
  ]);
  await worker.queue(batch, env, context);
  const result = await getQueueResult(batch, context);
  expect(result.explicitAcks).toEqual(['first']);
});
```

## D1 migrations

`readD1Migrations(directory)` is exported from the package root, and runs on the host. It reads each `.sql` file of the directory in filename order and returns `{ name, queries }[]`, with the filename as the name. It throws when the directory is missing. Statements are split on semicolons, except those inside a `--` or `/* */` comment, a quoted string or identifier, or the `BEGIN ... END` body of a `CREATE TRIGGER` (a `CASE ... END` inside it does not end the body). Each query keeps its semicolon.

`applyD1Migrations(database, migrations, table = 'd1_migrations')` is exported from `/runtime`. It creates Wrangler's table, `d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`, when it is missing and applies each migration the table does not list, in order, then resolves to the names it applied. A migration's statements and its row in the table run in one `batch`, which D1 commits together, so a failed migration leaves no row and runs again next time. Calling it again applies nothing. `table` must be a plain identifier. Because that table is the one `wrangler d1 migrations apply` keeps, a database a test seeded is in the state Wrangler expects.

It needs only `prepare` and `batch`, so it runs on the host against the database that `getD1Database` returns, or inside a suite against `env.DB`. `bindings` takes strings, so hand a suite the migrations as JSON.

```ts file=migrations.integration.test.ts
import { readD1Migrations, runSuiteInWorkerd } from '@lostgradient/workerd-testing';

const migrations = await readD1Migrations(new URL('./migrations', import.meta.url).pathname);

await runSuiteInWorkerd({
  suite: new URL('./schema.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB'],
  bindings: { MIGRATIONS: JSON.stringify(migrations) },
});
```

```ts file=schema.workerd-suite.ts
import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  applyD1Migrations,
  type D1Database,
  type D1Migration,
} from '@lostgradient/workerd-testing/runtime';

test('applies the migrations once', async () => {
  const migrations = JSON.parse(env['MIGRATIONS'] as string) as D1Migration[];
  const database = env['DB'] as D1Database;
  const first = await applyD1Migrations(database, migrations);
  expect(first).toEqual(migrations.map(({ name }) => name));
  expect(await applyD1Migrations(database, migrations)).toEqual([]);
});
```

## Using a wrangler file

`wrangler` takes the absolute path to a `wrangler.jsonc` or `wrangler.json`, so a consumer's deployable configuration is its test configuration. The file is read with Bun's JSONC parser (comments and trailing commas are fine), and `wrangler` itself is not a dependency. TOML is not accepted.

```ts file=wrangler.integration.test.ts
import { withWorker } from '@lostgradient/workerd-testing';

await withWorker(
  {
    entry: new URL('./worker.ts', import.meta.url).pathname,
    wrangler: new URL('./wrangler.jsonc', import.meta.url).pathname,
  },
  async ({ dispatchFetch }) => {
    await dispatchFetch('https://example.test/');
  },
);
```

Honored keys become Miniflare options:

- `compatibility_date`, which must equal `WORKERD_COMPATIBILITY_DATE` (or the `compatibilityDate` option, when you pass one), and `compatibility_flags`, added to `nodejs_compat` (unless `exactCompatibilityFlags` is set).
- `vars`, as plain-text bindings. Every value must be a string.
- `durable_objects.bindings` (`name`, `class_name`) with `migrations` (`tag`, `new_classes`, `new_sqlite_classes`). A class in `new_sqlite_classes` gets SQLite storage, and one in `new_classes` gets key-value storage. A class in no migration fails, because its storage would be undefined.
- `d1_databases`, `r2_buckets` and `kv_namespaces`, by `binding`. The identity keys inside them (`database_name`, `database_id`, `preview_database_id`, `migrations_dir`, `bucket_name`, `preview_bucket_name`, `jurisdiction`, `id`, `preview_id`) are accepted and ignored, because the local databases, buckets and namespaces are not the remote ones.
- `hyperdrive`, by `binding` and `localConnectionString`, which is required. Its `id` is accepted and ignored.
- `queues.producers` (`binding`, `queue`, `delivery_delay`) and `queues.consumers` (`queue`, `max_batch_size`, `max_batch_timeout`, `max_retries`, `retry_delay`, `dead_letter_queue`).
- `services` (`binding`, `service`, `entrypoint`). The service names an entry of `auxiliaryWorkers`.

Accepted and ignored, with no effect: `$schema`, `name`, `main` (the suite is the entry), `account_id`, `workers_dev`, `routes` and `observability`.

Any other key fails with an error that names it, such as `triggers` or `assets`, and so does an unknown key inside an honored section, such as `durable_objects.bindings[0].script_name`. A key is never ignored silently, so a deployable configuration cannot diverge from what the test ran. A missing `compatibility_date`, or one that differs from `WORKERD_COMPATIBILITY_DATE` (or from the `compatibilityDate` option), fails with an error that names both values.

An option passed directly wins over the file: it replaces the file's value for that option as a whole, so `bindings: { A: '1' }` replaces every variable in `vars` instead of adding to them.

## Mocking Workflow steps

A suite can run a Cloudflare Workflow and control it: replace a named step's result, make a step throw, skip `step.sleep` and `step.sleepUntil`, and wait for an instance to reach a status. The helpers are exported from `@lostgradient/workerd-testing/runtime`, and their names and the `modify` shape follow `introspectWorkflow` and `introspectWorkflowInstance` in `@cloudflare/vitest-plugin`. No `wrangler` and no internal workerd test binding is involved.

`runSuiteInWorkerd` takes `workflows`, a map from a binding name to `{ name, className }`. The suite module must export each class, which can be a re-export of the class under test. The generated entry exports an instrumented subclass of it under the same name, and Miniflare runs that subclass. The instrumentation wraps `run(event, step)` and hands the class a `step` whose `do`, `sleep` and `sleepUntil` it controls. It sees only those three methods: `waitForEvent` goes straight to the real `step`, and so does any config argument of `step.do`. A mocked `step.do` never runs its callback and is not retried, and the engine does not record it as a step.

```ts file=report-workflow.ts
import { WorkflowEntrypoint, type WorkflowStep } from 'cloudflare:workers';

export class ReportWorkflow extends WorkflowEntrypoint {
  async run(_event: unknown, step: WorkflowStep): Promise<number> {
    const rows = await step.do('fetch-rows', async () => [1, 2, 3]);
    await step.sleep('settle', '1 hour');
    return rows.length;
  }
}
```

```ts file=workflow.integration.test.ts
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

await runSuiteInWorkerd({
  suite: new URL('./workflow.workerd-suite.ts', import.meta.url).pathname,
  workflows: { REPORT: { name: 'report', className: 'ReportWorkflow' } },
});
```

- `introspectWorkflowInstance(binding, id)` returns a handle for one instance, with `modify`, `waitForStatus`, `dispose`, `[Symbol.asyncDispose]` and `id`. Call it before `create` starts the instance, and give `create` the same `id`, because an instance begins running as soon as it is created.
- `introspectWorkflow(binding)` returns a handle that applies to every instance the binding starts until it is disposed, with `modify`, `dispose` and `[Symbol.asyncDispose]`. `get()` returns a handle for each instance that began running since the handle was made, in the order they began. An instance can lag `create`, so wait on one before reading `get()`.
- `modify(callback)` calls `callback` with a modifier: `mockStepResult({ name }, value)` and `mockStepError({ name }, error)` replace every `step.do` of that name, and `disableSleeps(steps?)` skips every sleep, or only those named. A change on an instance's handle beats one on its binding's handle. A disposed handle stops applying, and its `modify` fails.
- `waitForStatus(status)` resolves when the instance has the status, which is `queued`, `running`, `paused`, `waiting`, `waitingForPause`, `errored`, `terminated` or `complete`. It also resolves before the instance exists. When the instance reaches a final status (`errored`, `terminated` or `complete`) that is not the one it waits for, it rejects with an error whose message and `status` property say which status the instance reached. **`waitForStatus` has no deadline of its own**: an instance that never gets there leaves the wait pending until the test's own timeout ends it. It polls the binding, one round trip per check, instead of waiting on a timer. The helper runs inside workerd, where the Bun-side `waitUntil` of `@lostgradient/testing` does not apply, so the host test's own hang guard is what bounds the case.

`binding` is the Workflow binding from `env`, or its name. Its name must be a key of `workflows`; any other binding fails with an error that says so.

```ts file=workflow.workerd-suite.ts
import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  introspectWorkflowInstance,
  type WorkflowBinding,
} from '@lostgradient/workerd-testing/runtime';

// The class under test: the generated entry instruments the suite's export.
export { ReportWorkflow } from './report-workflow.ts';

type Binding = WorkflowBinding & { create(options: { id: string }): Promise<unknown> };

test('completes without the real fetch or the real sleep', async () => {
  const binding = env['REPORT'] as Binding;
  const instance = introspectWorkflowInstance(binding, 'report-1');
  await instance.modify(async (modifier) => {
    await modifier.mockStepResult({ name: 'fetch-rows' }, [1, 2, 3]);
    await modifier.disableSleeps();
  });
  await binding.create({ id: 'report-1' });
  await instance.waitForStatus('complete');
  const status = await (await binding.get('report-1')).status();
  expect(status.output).toBeDefined();
});
```

## Reaching inside a Durable Object

A suite holds a Durable Object stub, which only sends requests. The helpers exported from `@lostgradient/workerd-testing/runtime` run code inside the object instead, with its live instance and state. Their names follow `cloudflare:test` in `@cloudflare/vitest-plugin`.

### Instrumentation

`runSuiteInWorkerd` instruments every class in `durableObjectClasses`, with no change to the class's source, whether it is a plain class or a subclass of `DurableObject`. The generated entry exports, under the original name, a subclass of the class. The subclass records the id of each instance it constructs. Its `fetch` checks for the reserved header `x-workerd-testing-callback`: with the header it runs the callback that `runInDurableObject` registered, with `(instance, state)`, and without it the request goes to the original `fetch`. A class that defines no `fetch` keeps the runtime's own answer to a plain request, which is the error `Handler does not export a fetch() function.`, and a test asserts it. The test module and the objects run in one isolate, so a module-scope registry carries the callback in and its outcome back with no serialization. A class that is not listed in `durableObjectClasses` is not instrumented, and the helpers fail on it.

### The I/O-context rule

workerd ties a Durable Object's storage to the object. SQL used from anywhere else, including the suite's own runner object, throws `Cannot perform I/O on behalf of a different Durable Object`. So a value such as `state.storage.sql`, or an adapter built on it, cannot be returned from `runInDurableObject` and used outside. `proxyIntoDurableObject` exists for that case.

### The helpers

- `runInDurableObject(stub, callback)` runs `callback(instance, state)` inside the object. It resolves to the callback's return value, or rejects with the error it threw.
- `runDurableObjectAlarm(stub)` resolves to `false` when the object has no alarm set. Otherwise it clears the alarm, awaits `alarm()` and resolves to `true`.
- `listDurableObjectIds(namespace)` returns the id string of every object of that namespace constructed in this host file's Miniflare instance, in construction order. This differs from the Vitest plugin, which lists the objects that have persisted storage: an object whose storage persisted but that nothing constructed in this run is absent, and an object constructed without storing anything is present.
- `evictDurableObject(stub)` aborts the object with `ctx.abort()`. The next request to the object builds a new instance from storage: instance fields reset and `ctx.storage` survives. workerd breaks every stub it handed out for the object, so after eviction take a new stub from the namespace; the stub you passed rejects every later request with the abort reason. The abort also closes the object's hibernatable sockets (1006). To keep them open, [evict from the host](#evicting-a-durable-object-from-the-host) instead.
- `proxyIntoDurableObject(stub, create)` runs `create(instance, state)` inside the object and returns a proxy of what it built. Each method call on the proxy runs inside the object. A method that returns an async iterable (`scan`, `keys`, `scanWithMetadata`) is collected inside, and the proxy yields the items outside: iterate the result with `for await`, or await it for the array. Properties that are not functions are read directly. The proxy keeps the object it built, so call `proxyIntoDurableObject` again after an eviction.

```ts file=storage-in-object.workerd-suite.ts
import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { proxyIntoDurableObject } from '@lostgradient/workerd-testing/runtime';

// The adapter under test, imported from its module: it reads and writes `state.storage.sql`.
declare class SqlStore {
  constructor(sql: unknown);
  put(key: string, value: Uint8Array): Promise<void>;
  scan(prefix: string): AsyncIterable<[key: string, value: Uint8Array]>;
}

test('puts and scans inside the object', async () => {
  const namespace = env['SQL_OBJECT'] as {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(input: string): Promise<Response> };
  };
  const storage = await proxyIntoDurableObject(
    namespace.get(namespace.idFromName('proxied')),
    (_instance, state) => new SqlStore(state.storage.sql),
  );
  await storage.put('a:one', new Uint8Array([1]));
  const keys: string[] = [];
  for await (const [key] of storage.scan('a:')) keys.push(key);
  expect(keys).toEqual(['a:one']);
});
```

## Coverage for code that runs in workerd

Bun's `--coverage` sees only the host process, so source that an in-workerd suite exercises counts as uncovered there. Set `WORKERD_TESTING_COVERAGE` to a directory (absolute, or relative to `process.cwd()`) and `runSuiteInWorkerd` collects coverage from workerd and writes it as LCOV. With the variable unset it opens no inspector port and writes nothing.

```bash
WORKERD_TESTING_COVERAGE="$PWD/coverage/workerd" bun test
```

Each host file that calls `runSuiteInWorkerd` writes one file into the directory when its last case ends. The file name is the host file's path relative to `process.cwd()` with `/` replaced by `__`, plus `.lcov.info` (`src/queue.integration.test.ts` becomes `src__queue.integration.test.ts.lcov.info`), so two host files never collide. It holds one `SF:` record for each repository source file the suite executed, with the original path (relative to `process.cwd()`, the form Bun's own LCOV reporter writes) and a `DA:` line for each line with code. Dependencies under `node_modules`, the runner's own modules (the `bun:test` stand-in, `runtime.ts` and the generated entry) and modules that are not files, such as `node:assert`, are left out. A suite that is cancelled or hangs, so that the host disposes workerd without waiting on it, writes no file.

The data is function-level. workerd intercepts V8's `Profiler` domain, so the precise coverage that Bun and Node report (`Profiler.takePreciseCoverage`) is unavailable. The collector reads `Profiler.getBestEffortCoverage` through Miniflare's inspector, once, as the instance is disposed. V8 answers with each function it has compiled and the number of times it ran, and the bundle's inline source map turns those ranges into source lines. Every line of a function that ran counts as hit, and every line of a function that did not run counts as zero, so a branch inside a function that ran is not told apart. A function that never ran and that nothing in the bundle references is not listed by V8 at all, and a function the bundler dropped is not in the bundle: neither gets a line. `coverage.integration.test.ts` asserts that `Profiler.startPreciseCoverage` is still refused, so a workerd release that allows it turns that test red and prompts a move to line-level data.

To merge the report with a workspace's own `coverage/lcov.info`, concatenate the records. LCOV readers add up the hits of a repeated `SF:` record, and both files name sources relative to the workspace:

```bash
bun test --coverage --coverage-reporter=lcov
cat coverage/workerd/*.lcov.info >> coverage/lcov.info
```

`lcov --add-tracefile coverage/lcov.info --add-tracefile coverage/workerd/<file> --output-file coverage/merged.info` does the same where `lcov` is installed. The report adds no threshold: coverage never fails a run.
