/**
 * COR-3230: the packed candidate and the released reader of revision 1 only, as two consumers
 * outside the repository see them. Each producer writes events as JSON text and each reader reads
 * them, under Node and then Bun. Every expected answer is written by hand in
 * `mixed-version-events.json`.
 */
import { $ } from 'bun';
import { mkdtemp, readlink, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { catalog } from '../../../package.json';

/**
 * The newest published Backchannel that reads revision 1 only, pinned by the registry's integrity.
 * It has no `./semantic-events-v2` export.
 */
export const PRIOR_READER = {
  name: '@lostgradient/backchannel',
  version: '0.3.0',
  integrity:
    'sha512-xCLjlsRCrkQajtScixINt3JeWEYFjNCa4BMWdpySDUm0qozTiVwDe3Jd5qXksPJAL++fahI+R1c4drSa6DnRiw==',
} as const;

const repository = join(import.meta.dir, '../../..');
const fixturePath = join(import.meta.dir, 'mixed-version-events.json');

/** One event of a fixture row, in the revision asked for. It imports nothing. */
const buildModule = `
  export function eventOf(fixture, row, version) {
    const execution = {
      kind: 'execution',
      engine: 'temporal',
      reference: {
        kind: 'workflow-execution',
        connectionId: 'mixed-connection',
        namespace: 'mixed',
        workflowId: row.execution,
        runId: fixture.runs[row.execution],
      },
    };
    const observation = {
      provider: 'fixture-provider',
      model: 'fixture-model',
      outcome: row.phase === 'committed' ? 'succeeded' : 'started',
    };
    const unknown = { source: 'unknown' };
    return {
      version,
      eventId: row.eventId,
      streamId: row.execution + '-model',
      observationId: row.dispatch,
      sequence: row.sequence,
      observedAt: '2026-01-01T00:00:00.000Z',
      phase: row.phase,
      identity: {
        execution,
        operation: { kind: 'operation', scope: 'mixed-operations', id: 'operation-' + row.execution, name: 'checkout', target: execution },
        attempt: { kind: 'attempt', scope: 'mixed-worker', id: row.attempt, execution },
      },
      kind: 'model',
      observation: version === 1 ? observation : {
        ...observation,
        billing: 'api-key',
        purpose: 'model-inference',
        senderClaim: { runtime: 'local' },
        usage: { inputTokens: unknown, outputTokens: unknown, cachedInputTokens: unknown, reasoningTokens: unknown },
      },
    };
  }
`;

/** The released producer: revision 1 events, and the released package's keys for every row. */
const priorProducerModule = `
  import { deepStrictEqual } from 'node:assert';
  import { readFileSync, writeFileSync } from 'node:fs';
  import { SemanticEventSchema, semanticEventKey, semanticModelCallKey, semanticObservationKey } from '@lostgradient/backchannel/semantic-events';
  import { eventOf } from './build.mjs';

  const fixture = JSON.parse(readFileSync('fixture.json', 'utf8'));
  const encode = (row) => {
    const built = eventOf(fixture, row, 1);
    const body = JSON.stringify(SemanticEventSchema.parse(built));
    deepStrictEqual(JSON.parse(body), built);
    return body;
  };
  const batches = fixture.batches
    .filter((batch) => batch.producer === 'prior')
    .map((batch) => batch.rows.map((row) => ({ tenant: row.tenant, body: encode(row) })));
  const keys = fixture.batches.flatMap((batch) => batch.rows).map((row) => {
    const event = JSON.parse(encode(row));
    return [semanticEventKey(row.tenant, event), semanticObservationKey(row.tenant, event), semanticModelCallKey(row.tenant, event)];
  });
  writeFileSync('wire.json', JSON.stringify({ batches, keys }));
`;

/** The candidate producer: each batch in the revision its receiver advertised. */
const candidateProducerModule = `
  import { deepStrictEqual, strictEqual } from 'node:assert';
  import { readFileSync, writeFileSync } from 'node:fs';
  import { SemanticEventSchema, semanticEventKey, semanticModelCallKey, semanticObservationKey } from '@lostgradient/backchannel/semantic-events';
  import { SemanticEventV2Schema, selectSemanticEventRevision } from '@lostgradient/backchannel/semantic-events-v2';
  import { eventOf } from './build.mjs';

  const fixture = JSON.parse(readFileSync('fixture.json', 'utf8'));
  const schemas = { 1: SemanticEventSchema, 2: SemanticEventV2Schema };
  const encode = (row, revision) => {
    const built = eventOf(fixture, row, revision);
    const body = JSON.stringify(schemas[revision].parse(built));
    deepStrictEqual(JSON.parse(body), built);
    return body;
  };
  const revisions = [];
  const batches = fixture.batches
    .filter((batch) => batch.producer === 'candidate')
    .map((batch) => {
      const revision = selectSemanticEventRevision(batch.advertised);
      revisions.push(revision);
      return batch.rows.map((row) => ({ tenant: row.tenant, body: encode(row, revision) }));
    });
  const keys = fixture.batches.flatMap((batch) => batch.rows).map((row) => {
    const event = JSON.parse(encode(row, 2));
    return [semanticEventKey(row.tenant, event), semanticObservationKey(row.tenant, event), semanticModelCallKey(row.tenant, event)];
  });
  // Execution identity is not part of the call key: the stream has to separate executions.
  const [row] = fixture.batches[0].rows;
  const first = eventOf(fixture, row, 1);
  const elsewhere = eventOf(fixture, { ...row, execution: 'execution-y' }, 1);
  strictEqual(
    semanticModelCallKey(row.tenant, { ...elsewhere, streamId: first.streamId }),
    semanticModelCallKey(row.tenant, first),
  );
  writeFileSync('wire.json', JSON.stringify({ batches, keys, revisions }));
`;

/**
 * A receiver: it deduplicates by event key within the authenticated tenant, counts model calls by
 * call key, orders each stream and appends what it accepts to its ledger.
 */
const receiverModule = (imports: string, read: string) => `
  import { appendFileSync, readFileSync } from 'node:fs';
  import { isDeepStrictEqual } from 'node:util';
  import { compareSemanticEventOrder, semanticEventKey, semanticModelCallKey } from '@lostgradient/backchannel/semantic-events';
  ${imports}

  ${read}

  // Mulberry32, so that a failing order can be run again. Seed 0 keeps the order sent.
  function shuffled(list, seed) {
    if (seed === 0) return list;
    let state = seed;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
    const copy = [...list];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [copy[index], copy[other]] = [copy[other], copy[index]];
    }
    return copy;
  }

  const { deliveries, seed = 0, ledger } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const seen = new Map();
  const calls = {};
  const streams = {};
  const accepted = { revision1: 0, revision2: 0 };
  const refusals = [];
  let duplicates = 0;
  let conflicts = 0;
  const order = shuffled(deliveries, seed);
  for (const { tenant, body } of order) {
    const result = read(JSON.parse(body));
    if (!result.ok) {
      refusals.push(result.code);
      continue;
    }
    const key = semanticEventKey(tenant, result.event);
    if (seen.has(key)) {
      if (isDeepStrictEqual(seen.get(key), result.event)) duplicates += 1;
      else conflicts += 1;
      continue;
    }
    seen.set(key, result.event);
    accepted['revision' + result.revision] += 1;
    if (result.event.kind === 'model') (calls[tenant] ??= new Set()).add(semanticModelCallKey(tenant, result.event));
    (streams[tenant + ' ' + result.event.streamId] ??= []).push(result.event);
    if (ledger) appendFileSync(ledger, JSON.stringify({ tenant, body }) + '\\n');
  }
  console.log(JSON.stringify({
    calls: Object.fromEntries(Object.entries(calls).map(([tenant, set]) => [tenant, set.size])),
    accepted,
    duplicates,
    refused: refusals.length,
    conflicts,
    streams: Object.fromEntries(Object.entries(streams).map(([stream, events]) =>
      [stream, events.toSorted(compareSemanticEventOrder).map((event) => event.eventId)])),
    reordered: order.some((delivery, index) => delivery !== deliveries[index]),
  }));
`;

const priorReceiverModule = receiverModule(
  `import { SemanticEventSchema } from '@lostgradient/backchannel/semantic-events';`,
  `const read = (input) => {
    const parsed = SemanticEventSchema.safeParse(input);
    return parsed.success ? { ok: true, revision: 1, event: parsed.data } : { ok: false, code: 'refused' };
  };`,
);

const candidateReceiverModule = receiverModule(
  `import { readSemanticEvent } from '@lostgradient/backchannel/semantic-events-v2';`,
  `const read = readSemanticEvent;`,
);

/** Where a probe's consumer finds the schema and its one dependency. */
const resolvedSpecifiers = `['@lostgradient/backchannel/semantic-events', 'zod'].map((specifier) => import.meta.resolve(specifier))`;

/** What each reader answers to a revision it does not read, and to a revision 1 event with more. */
const priorProbeModule = `
  import { readFileSync } from 'node:fs';
  import { SemanticEventSchema } from '@lostgradient/backchannel/semantic-events';

  const { event, inputs } = JSON.parse(readFileSync('probe.json', 'utf8'));
  const answer = (input) => SemanticEventSchema.safeParse(input).success ? 'accepted' : 'refused';
  console.log(JSON.stringify({
    otherRevisions: inputs.map(answer),
    refusedFields: Object.entries(JSON.parse(readFileSync('fields.json', 'utf8')))
      .filter(([field, value]) => answer({ ...event, observation: { ...event.observation, [field]: value } }) === 'refused')
      .map(([field]) => field)
      .toSorted(),
    // A version 1 count has no source, so an estimate written into one is accepted.
    bareEstimate: answer({ ...event, observation: { ...event.observation, inputTokens: 900 } }),
    resolved: ${resolvedSpecifiers},
  }));
`;

const candidateProbeModule = `
  import { readFileSync, writeFileSync } from 'node:fs';
  import { readSemanticEvent } from '@lostgradient/backchannel/semantic-events-v2';
  import { eventOf } from './build.mjs';

  const fixture = JSON.parse(readFileSync('fixture.json', 'utf8'));
  const event = eventOf(fixture, fixture.batches[0].rows[0], 1);
  const { version, ...unversioned } = event;
  const inputs = [{ ...event, version: 2 }, { ...event, version: 3 }, { ...event, version: '2' }, unversioned];
  const packaged = JSON.parse(readFileSync(new URL('./node_modules/@lostgradient/backchannel/src/__fixtures__/semantic-events-v2.json', import.meta.url), 'utf8'));
  const version1Fields = ['provider', 'model', 'outcome'];
  const fields = Object.fromEntries(packaged
    .filter((entry) => entry.kind === 'model')
    .flatMap((entry) => Object.entries(entry.observation))
    .filter(([field]) => !version1Fields.includes(field)));
  writeFileSync(process.argv[2] + '/probe.json', JSON.stringify({ event, inputs }));
  writeFileSync(process.argv[2] + '/fields.json', JSON.stringify(fields));
  console.log(JSON.stringify({
    otherRevisions: inputs.map((input) => readSemanticEvent(input).code ?? 'accepted'),
    resolved: ${resolvedSpecifiers},
  }));
`;

/**
 * The receiver rolls back to the released reader while a revision 2 batch is held. Then the producer
 * sends new dispatches in revision 1, and the receiver rolls forward again.
 */
const rollbackModule = `
  import { deepStrictEqual, strictEqual } from 'node:assert';
  import { execFileSync } from 'node:child_process';
  import { readFileSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { SemanticEventSchema } from '@lostgradient/backchannel/semantic-events';
  import { selectSemanticEventRevision, semanticAuthoritativeTokenUsage } from '@lostgradient/backchannel/semantic-events-v2';

  const priorDirectory = process.argv[2];
  const ledger = process.argv[3];
  const packaged = JSON.parse(readFileSync(new URL('./node_modules/@lostgradient/backchannel/src/__fixtures__/semantic-events-v2.json', import.meta.url), 'utf8'));
  const models = packaged.filter((event) => event.kind === 'model');
  const pristine = structuredClone(models);
  const tenant = 'tenant-a';
  const encode = (event) => ({ tenant, body: JSON.stringify(event) });
  const flags = process.versions.bun ? ['--no-install'] : [];

  function deliver(directory, deliveries) {
    writeFileSync('delivery.json', JSON.stringify({ deliveries, ledger }));
    const output = execFileSync(process.execPath, [...flags, join(directory, 'receiver.mjs'), join(process.cwd(), 'delivery.json')], { cwd: directory });
    return JSON.parse(output.toString());
  }

  const recorded = models.slice(0, 2);
  strictEqual(deliver(process.cwd(), recorded.map(encode)).accepted.revision2, recorded.length);
  const ledgerBefore = readFileSync(ledger, 'utf8');

  const held = models.slice(2);
  const batch = held.map(encode);
  const batchBefore = structuredClone(batch);
  let receiver = process.cwd();
  const gate = Promise.withResolvers();
  const inFlight = gate.promise.then(() => deliver(receiver, batch));
  receiver = priorDirectory;
  gate.resolve();
  const outcome = await inFlight;
  strictEqual(outcome.refused, batch.length);
  deepStrictEqual(outcome.accepted, { revision1: 0, revision2: 0 });
  // The producer's report. It rewrites nothing that was sent: the same event identifier with other
  // contents would be a conflict.
  const unsupportedDelivery = { status: 'unsupported', eventIds: held.map((event) => event.eventId) };
  deepStrictEqual(models, pristine);
  deepStrictEqual(batch, batchBefore);
  strictEqual(readFileSync(ledger, 'utf8'), ledgerBefore);

  // Dispatches that finish after the rollback. The released receiver advertises nothing.
  const revision = selectSemanticEventRevision(undefined);
  strictEqual(revision, 1);
  const version1Counts = {};
  const unsupported = {};
  const projected = models.map((event) => {
    const counts = semanticAuthoritativeTokenUsage(event);
    const { provider, model, outcome, usage, ...rest } = event.observation;
    const carried = Object.fromEntries(['inputTokens', 'outputTokens']
      .filter((name) => counts[name] !== undefined)
      .map((name) => [name, counts[name]]));
    version1Counts[event.eventId] = carried;
    unsupported[event.eventId] = [
      ...Object.keys(rest),
      ...Object.entries(usage)
        .filter(([name, count]) => count.source !== 'unknown' && !Object.hasOwn(carried, name))
        .map(([name]) => 'usage.' + name),
    ].toSorted();
    return SemanticEventSchema.parse({
      ...event,
      version: revision,
      eventId: event.eventId + '-after',
      observationId: event.observationId + '-after',
      sequence: event.sequence + 100,
      observation: { provider, model, outcome, ...carried },
    });
  });
  const after = deliver(priorDirectory, projected.map(encode));
  strictEqual(after.refused, 0);
  strictEqual(after.accepted.revision1, models.length);
  strictEqual(readFileSync(ledger, 'utf8').startsWith(ledgerBefore), true);
  deepStrictEqual(models, pristine);

  // The receiver reads revision 2 again, and the producer sends the retained batch unchanged.
  const forward = deliver(process.cwd(), [...recorded.map(encode), ...batch]);
  deepStrictEqual(forward.accepted, { revision1: 0, revision2: models.length });

  console.log(JSON.stringify({
    recordedBefore: recorded.map((event) => event.eventId),
    inFlight: unsupportedDelivery.eventIds,
    callsAfterRollForward: forward.calls[tenant],
    version1Counts,
    unsupported,
  }));
`;

const priorTypes = `
  import { SemanticEventSchema, semanticModelCallKey, type SemanticEvent } from '@lostgradient/backchannel/semantic-events';
  // @ts-expect-error the released reader has no revision 2 entry
  import type { SemanticEventV2 } from '@lostgradient/backchannel/semantic-events-v2';

  export function callKey(input: unknown): string {
    const event: SemanticEvent = SemanticEventSchema.parse(input);
    if (event.kind !== 'model') throw new Error('Not a model call');
    return semanticModelCallKey('tenant', event);
  }
  export type Absent = SemanticEventV2;
`;

const candidateTypes = `
  import { semanticModelCallKey } from '@lostgradient/backchannel/semantic-events';
  import {
    readSemanticEvent,
    selectSemanticEventRevision,
    semanticAuthoritativeTokenUsage,
    type SemanticEventRevision,
  } from '@lostgradient/backchannel/semantic-events-v2';

  export const revision: SemanticEventRevision | undefined = selectSemanticEventRevision([1, 2]);
  export function account(input: unknown): [string, number | undefined] | undefined {
    const read = readSemanticEvent(input);
    if (!read.ok || read.event.kind !== 'model') return undefined;
    // A revision 1 count has no source, so none of it is authoritative by type.
    const tokens = read.revision === 2 ? semanticAuthoritativeTokenUsage(read.event).inputTokens : undefined;
    return [semanticModelCallKey('tenant', read.event), tokens];
  }
`;

const fixtureSchema = async () =>
  (await Bun.file(fixturePath).json()) as {
    expected: {
      candidate: Record<string, unknown>;
      prior: Record<string, unknown>;
      modelObservationFieldsVersion1Refuses: string[];
      otherRevisions: { candidate: string[]; prior: string[] };
      rollback: Record<string, unknown>;
    };
  };

function assertSame(label: string, actual: unknown, expected: unknown): void {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

/** The names of the workspaces a published consumer must never install. */
async function privateWorkspaceNames(): Promise<Set<string>> {
  const names = new Set<string>();
  for await (const path of new Bun.Glob('{applications,testing,plugins}/*/package.json').scan({
    cwd: repository,
  })) {
    names.add(((await Bun.file(join(repository, path)).json()) as { name: string }).name);
  }
  return names;
}

/**
 * Fails unless everything the consumer installed is its own copy from the registry or a tarball:
 * no link, no workspace path and no application or testing workspace. Returns the closure.
 */
async function installedClosure(consumer: string): Promise<string[]> {
  const root = await realpath(consumer);
  const lock = (await Bun.file(join(consumer, 'package-lock.json')).json()) as {
    packages: Record<string, { resolved?: string; link?: boolean }>;
  };
  const excluded = await privateWorkspaceNames();
  if (excluded.size === 0) throw new Error('No private workspace was found to exclude');
  const names: string[] = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '') continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const resolved = entry.resolved ?? '';
    if (
      entry.link === true ||
      !(resolved.startsWith('https://registry.npmjs.org/') || /^file:.*\.tgz$/u.test(resolved))
    ) {
      throw new Error(`${path} did not come from the registry or a tarball: ${resolved}`);
    }
    if (excluded.has(name)) throw new Error(`The consumer installed the workspace ${name}`);
    const installed = join(consumer, path);
    const linked = await readlink(installed).then(
      () => true,
      () => false,
    );
    const real = await realpath(installed);
    if (linked || !real.startsWith(root + sep)) {
      throw new Error(`${path} is a link or leaves the consumer`);
    }
    names.push(name);
  }
  return names.toSorted();
}

/** Every package the two event schema entries of the installed tarball import, directly or not. */
async function schemaImports(consumer: string): Promise<string[]> {
  const dist = join(consumer, 'node_modules/@lostgradient/backchannel/dist');
  const pending = ['semantic-events.js', 'semantic-events-v2.js'];
  const files = new Set<string>();
  const packages = new Set<string>();
  const transpiler = new Bun.Transpiler({ loader: 'js' });
  for (const file of pending) {
    if (files.has(file)) continue;
    files.add(file);
    for (const { path } of transpiler.scanImports(await Bun.file(join(dist, file)).text())) {
      if (path.startsWith('./')) pending.push(path.slice(2));
      else packages.add(path);
    }
  }
  return [...packages].toSorted();
}

/** Installs the pinned prior reader, after its integrity matches, into an empty directory. */
async function installPriorReader(directory: string): Promise<void> {
  await Bun.write(join(directory, 'package.json'), '{"private":true,"type":"module"}');
  const receipts = (await $`npm pack ${`${PRIOR_READER.name}@${PRIOR_READER.version}`} --json`
    .cwd(directory)
    .quiet()
    .json()) as object;
  // npm 11 lists the receipts and npm 12 keys them by package name.
  const [packed] = Object.values(receipts) as [{ integrity: string; filename: string }];
  assertSame('prior reader integrity', packed.integrity, PRIOR_READER.integrity);
  await $`npm install --ignore-scripts --no-audit --no-fund ${join(directory, packed.filename)} ${`typescript@${catalog.typescript}`}`
    .cwd(directory)
    .quiet();
}

async function typeCheck(directory: string, source: string): Promise<void> {
  await Bun.write(join(directory, 'typed-consumer.ts'), source);
  await Bun.write(
    join(directory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        lib: ['es2023', 'dom'],
        types: [],
      },
      include: ['typed-consumer.ts'],
    }),
  );
  await $`node ${join(directory, 'node_modules/typescript/bin/tsc')} -p tsconfig.json`.cwd(
    directory,
  );
}

/** What one reader made of the deliveries. */
interface ReaderReport {
  readonly calls: Record<string, number>;
  readonly accepted: { readonly revision1: number; readonly revision2: number };
  readonly duplicates: number;
  readonly refused: number;
}

/** Both producers into both readers, and the rollback, under one runtime. */
async function runMixedVersions(
  runtime: string[],
  candidate: string,
  prior: string,
): Promise<{ candidate: ReaderReport; prior: ReaderReport }> {
  const fixture = await fixtureSchema();
  const run = async (directory: string, ...parameters: string[]): Promise<string> =>
    await $`${[...runtime, ...parameters]}`.cwd(directory).text();

  await run(prior, 'producer.mjs');
  await run(candidate, 'producer.mjs');
  type Wire = {
    batches: { tenant: string; body: string }[][];
    keys: string[][];
    revisions?: number[];
  };
  const released = (await Bun.file(join(prior, 'wire.json')).json()) as Wire;
  const packed = (await Bun.file(join(candidate, 'wire.json')).json()) as Wire;
  assertSame('keys of the two packages', packed.keys, released.keys);
  assertSame('negotiated revisions', packed.revisions, [2, 1]);

  // Every batch twice, so each delivery has a retransmission.
  const deliveries = [...released.batches, ...packed.batches].flatMap((batch) => [
    ...batch,
    ...batch,
  ]);
  const observed = {} as { candidate: ReaderReport; prior: ReaderReport };
  for (const [reader, directory] of [
    ['candidate', candidate],
    ['prior', prior],
  ] as const) {
    for (const seed of [0, 1, 2, 3]) {
      const input = join(directory, 'deliveries.json');
      await Bun.write(input, JSON.stringify({ deliveries, seed }));
      const { reordered, ...report } = JSON.parse(
        await run(directory, 'receiver.mjs', input),
      ) as Record<string, unknown>;
      assertSame(`${reader} reader reordered, seed ${seed}`, reordered, seed !== 0);
      // Only the ledger order depends on the order of delivery.
      assertSame(`${reader} reader, seed ${seed}`, report, fixture.expected[reader]);
      observed[reader] = report as unknown as ReaderReport;
    }
  }

  type Probe = { resolved: string[]; otherRevisions: string[] };
  /** A probe's answers, after its imports are shown to come from its own directory. */
  const probe = async (directory: string, ...parameters: string[]) => {
    const { resolved, ...answers } = JSON.parse(
      await run(directory, 'probe.mjs', ...parameters),
    ) as Probe;
    const own = pathToFileURL(join(await realpath(directory), 'node_modules') + sep).href;
    assertSame(
      `imports outside ${directory}`,
      resolved.filter((url) => !url.startsWith(own)),
      [],
    );
    return answers;
  };
  assertSame('candidate reader on other revisions', await probe(candidate, prior), {
    otherRevisions: fixture.expected.otherRevisions.candidate,
  });
  assertSame('prior reader on other revisions and fields', await probe(prior), {
    otherRevisions: fixture.expected.otherRevisions.prior,
    refusedFields: fixture.expected.modelObservationFieldsVersion1Refuses,
    bareEstimate: 'accepted',
  });

  const ledger = join(candidate, 'ledger.jsonl');
  await rm(ledger, { force: true });
  const rollback = JSON.parse(await run(candidate, 'rollback.mjs', prior, ledger)) as {
    unsupported: Record<string, string[]>;
  };
  const expected = fixture.expected.rollback as { unsupported: Record<string, string[]> };
  // The fixture states the unsupported fields of a reported, an estimated and a charged dispatch.
  rollback.unsupported = Object.fromEntries(
    Object.entries(rollback.unsupported).filter(([eventId]) =>
      Object.hasOwn(expected.unsupported, eventId),
    ),
  );
  assertSame('rollback', rollback, expected);
  return observed;
}

/** What the check proved, for the release log. */
export interface InstalledBackchannelReport {
  readonly prior: typeof PRIOR_READER;
  readonly observed: Record<string, { candidate: ReaderReport; prior: ReaderReport }>;
  readonly closure: { readonly candidate: string[]; readonly prior: string[] };
  readonly schemaImports: string[];
}

/**
 * Checks the installed candidate in `consumer` against the pinned prior reader. It installs the
 * prior reader and TypeScript from npm, so it needs the network.
 */
export async function verifyInstalledBackchannel(
  consumer: string,
): Promise<InstalledBackchannelReport> {
  const prior = await mkdtemp(join(tmpdir(), 'corvidae-prior-backchannel-consumer-'));
  try {
    await installPriorReader(prior);
    await $`npm install --ignore-scripts --no-audit --no-fund ${`typescript@${catalog.typescript}`}`
      .cwd(consumer)
      .quiet();

    const modules = {
      [prior]: {
        'producer.mjs': priorProducerModule,
        'receiver.mjs': priorReceiverModule,
        'probe.mjs': priorProbeModule,
      },
      [consumer]: {
        'producer.mjs': candidateProducerModule,
        'receiver.mjs': candidateReceiverModule,
        'probe.mjs': candidateProbeModule,
        'rollback.mjs': rollbackModule,
      },
    };
    const fixture = await Bun.file(fixturePath).text();
    for (const [directory, files] of Object.entries(modules)) {
      await Bun.write(join(directory, 'fixture.json'), fixture);
      await Bun.write(join(directory, 'build.mjs'), buildModule);
      for (const [name, source] of Object.entries(files)) {
        await Bun.write(join(directory, name), source);
      }
    }

    await typeCheck(prior, priorTypes);
    await typeCheck(consumer, candidateTypes);
    const closure = {
      candidate: await installedClosure(consumer),
      prior: await installedClosure(prior),
    };
    const imports = await schemaImports(consumer);
    assertSame('event schema imports', imports, ['zod']);
    const observed: InstalledBackchannelReport['observed'] = {};
    for (const runtime of [['node'], ['bun', '--no-install']]) {
      observed[runtime.join(' ')] = await runMixedVersions(runtime, consumer, prior);
    }
    const report: InstalledBackchannelReport = {
      prior: PRIOR_READER,
      observed,
      closure,
      schemaImports: imports,
    };
    process.stdout.write(
      'Mixed-version semantic events verified: ' + JSON.stringify(report) + '\n',
    );
    return report;
  } finally {
    await rm(prior, { recursive: true, force: true });
  }
}
