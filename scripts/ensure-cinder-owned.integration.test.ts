import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflow, type Engine, type WorkflowContext } from '../packages/weft/src/index.ts';

import { startHost } from '../applications/interborough/src/host/host.ts';
import {
  CINDER_PACKAGE_NAME,
  TOKENS_PACKAGE_NAME,
} from '../components/core/scripts/ensure-cinder-generated.ts';
import { isProcessAlive, retireOwnedProcessLease } from '../packages/process-lease/src/index.ts';
import { spawnPipedWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { waitUntil } from '../testing/testing/src/wait-until.ts';

const siblingHome = mkdtempSync(join(tmpdir(), 'cinder-owned-sibling-'));
const sibling = await startHost({
  environment: { INTERBOROUGH_HOME: join(siblingHome, 'sibling-home') },
  port: 0,
  log: () => {},
});
const siblingArtifact = await sibling.bureau.assets!.admit(
  {
    source: { kind: 'inline', bytes: new TextEncoder().encode('preserved sibling artifact') },
    declaredMediaType: 'text/plain',
  },
  { id: 'anonymous:local' },
);
await siblingArtifact.work.result();
const siblingEngine = sibling.engine as Engine;
siblingEngine.register(
  workflow({ name: 'sibling-qualification' }).execute(async function* (_context: WorkflowContext) {
    return 'completed';
  }),
);
const siblingChecks: Array<{ status: number; result: unknown; digest: string }> = [];
const cleanupMilliseconds: number[] = [];
async function verifySibling(id: string) {
  const response = await fetch(new URL('/host/status', sibling.url));
  const status = response.status;
  const handle = await siblingEngine.start('sibling-qualification', null, { id });
  const result = await handle.result();
  const asset = await sibling.bureau.assets!.resolve(
    { assetId: siblingArtifact.assetId },
    { id: 'anonymous:local' },
  );
  if (asset.content.kind !== 'bytes') throw new Error('Expected sibling artifact bytes.');
  siblingChecks.push({
    status,
    result,
    digest: createHash('sha256').update(asset.content.bytes).digest('hex'),
  });
}

const fixtures: string[] = [siblingHome];

/**
 * A fixture root mirrors the real layout: its `workspaces` list is how the helper finds the
 * workspaces named for tokens and Cinder, and the tokens workspace generates first. Each
 * workspace's `metadata` script is the script the test passes.
 */
function fixtureRoot(
  prefix: string,
  tokensMetadata: string,
  cinderMetadata: string,
): { root: string; tokens: string; cinder: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  fixtures.push(root);
  const tokens = join(root, 'components/tokens');
  const cinder = join(root, 'components/core');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['components/*'] }));
  for (const [directory, name, script] of [
    [tokens, TOKENS_PACKAGE_NAME, tokensMetadata],
    [cinder, CINDER_PACKAGE_NAME, cinderMetadata],
  ] as const) {
    mkdirSync(join(directory, 'src'), { recursive: true });
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify({ name, scripts: { metadata: 'bun metadata.ts' } }),
    );
    writeFileSync(join(directory, 'metadata.ts'), script);
  }
  return { root, tokens, cinder };
}

/** A generator that serves a page and publishes its address in `build-url`. */
const serving =
  'const server = Bun.serve({port:0,hostname:"127.0.0.1",fetch:()=>new Response("building")}); await Bun.write("build-url", server.url.href);';
/** A generator that finishes at once, as the tokens step does when Cinder's is the one under test. */
const finishing = 'await Bun.write("finished", "done");';
/** A generator that must never run. */
const forbidden = 'await Bun.write("should-not-run", "bad")';

type Started = ReturnType<typeof startOwner>;

/** Start the owner process on `root`, draining its output and keeping what it wrote to standard error. */
function startOwner(root: string, scenario?: string) {
  const owner = spawnPipedWithHangGuard([
    process.execPath,
    join(import.meta.dir, 'ensure-cinder-owned.test-support.ts'),
    root,
    ...(scenario === undefined ? [] : [scenario]),
  ]);
  void new Response(owner.stdout).text();
  const standardError = new Response(owner.stderr).text();
  return { owner, standardError };
}

/**
 * Wait for `ready`, and fail with the owner's standard error as soon as the owner exits without
 * it, so a broken owner fails with its reason instead of after the hang guard.
 */
async function waitForOwner(
  started: Started,
  ready: () => boolean,
  message: string,
): Promise<void> {
  let exitCode: number | null | undefined;
  void started.owner.exited.then((code) => {
    exitCode = code;
  });
  await waitUntil(() => ready() || exitCode !== undefined, { message });
  if (!ready()) {
    throw new Error(
      `The owner exited (${String(exitCode)}) before ${message}: ${await started.standardError}`,
    );
  }
}

const main = fixtureRoot('cinder-owned-', finishing, serving);
const { root, cinder } = main;
const mainStarted = startOwner(root);
const owner = mainStarted.owner;
let stopped = false;
let response = '';
let closed = false;
try {
  await waitForOwner(
    mainStarted,
    () => existsSync(join(cinder, 'build-url')),
    'the owned generator to start',
  );
  const url = readFileSync(join(cinder, 'build-url'), 'utf8');
  const buildResponse = await fetch(url);
  response = await buildResponse.text();
  owner.kill('SIGKILL');
  await owner.exited;
  stopped = true;
  const lock = join(cinder, '.generate-lock');
  const cleanupStart = performance.now();
  await retireOwnedProcessLease(lock, root);
  await retireOwnedProcessLease(lock, root);
  cleanupMilliseconds.push(performance.now() - cleanupStart);
  closed = await fetch(url).then(
    () => false,
    () => true,
  );
  await verifySibling('after-build-interruption');
} finally {
  if (!stopped) owner.kill('SIGKILL');
}

// The lock and the lease span both steps, so an interruption during the tokens step is retired the
// same way, and Cinder's generator never starts.
const interruptedTokens = fixtureRoot('cinder-owned-tokens-', serving, forbidden);
const tokensStarted = startOwner(interruptedTokens.root);
let tokensStopped = false;
let tokensResponse = '';
let tokensClosed = false;
try {
  await waitForOwner(
    tokensStarted,
    () => existsSync(join(interruptedTokens.tokens, 'build-url')),
    'the tokens generator to start',
  );
  const url = readFileSync(join(interruptedTokens.tokens, 'build-url'), 'utf8');
  const tokensPage = await fetch(url);
  tokensResponse = await tokensPage.text();
  tokensStarted.owner.kill('SIGKILL');
  await tokensStarted.owner.exited;
  tokensStopped = true;
  const lock = join(interruptedTokens.cinder, '.generate-lock');
  const cleanupStart = performance.now();
  await retireOwnedProcessLease(lock, interruptedTokens.root);
  await retireOwnedProcessLease(lock, interruptedTokens.root);
  cleanupMilliseconds.push(performance.now() - cleanupStart);
  tokensClosed = await fetch(url).then(
    () => false,
    () => true,
  );
  await verifySibling('after-tokens-build-interruption');
} finally {
  if (!tokensStopped) tokensStarted.owner.kill('SIGKILL');
}

const pre = fixtureRoot('cinder-owned-pre-registration-', forbidden, forbidden);
const preRoot = pre.root;
const preCinder = pre.cinder;
const preStarted = startOwner(preRoot, 'before-registration');
const preOwner = preStarted.owner;
let preStopped = false;
let gatePid = 0;
try {
  await waitForOwner(
    preStarted,
    () => existsSync(join(preRoot, 'gate-pid')),
    'the unregistered generator gate',
  );
  gatePid = Number(readFileSync(join(preRoot, 'gate-pid'), 'utf8'));
  preOwner.kill('SIGKILL');
  await preOwner.exited;
  preStopped = true;
  await waitUntil(() => !isProcessAlive(gatePid), {
    message: 'the unregistered generator gate to exit',
  });
  const cleanupStart = performance.now();
  await retireOwnedProcessLease(join(preCinder, '.generate-lock'), preRoot);
  await retireOwnedProcessLease(join(preCinder, '.generate-lock'), preRoot);
  cleanupMilliseconds.push(performance.now() - cleanupStart);
  await verifySibling('after-group-registration-interruption');
} finally {
  if (!preStopped) preOwner.kill('SIGKILL');
}

const unpublished = fixtureRoot('cinder-owned-unpublished-', forbidden, forbidden);
const unpublishedRoot = unpublished.root;
const unpublishedCinder = unpublished.cinder;
const unpublishedStarted = startOwner(unpublishedRoot, 'before-publication');
const unpublishedOwner = unpublishedStarted.owner;
let unpublishedStopped = false;
let pendingBefore = 0;
let pendingAfter = 0;
try {
  await waitForOwner(
    unpublishedStarted,
    () => existsSync(join(unpublishedRoot, 'before-publication')),
    'the staged generation owner',
  );
  pendingBefore = readdirSync(unpublishedCinder).filter((entry) =>
    entry.startsWith('.generate-lock.pending-'),
  ).length;
  unpublishedOwner.kill('SIGKILL');
  await unpublishedOwner.exited;
  unpublishedStopped = true;
  const cleanupStart = performance.now();
  await retireOwnedProcessLease(join(unpublishedCinder, '.generate-lock'), unpublishedRoot);
  await retireOwnedProcessLease(join(unpublishedCinder, '.generate-lock'), unpublishedRoot);
  cleanupMilliseconds.push(performance.now() - cleanupStart);
  pendingAfter = readdirSync(unpublishedCinder).filter((entry) =>
    entry.startsWith('.generate-lock.pending-'),
  ).length;
  await verifySibling('after-lease-publication-interruption');
} finally {
  if (!unpublishedStopped) unpublishedOwner.kill('SIGKILL');
}
console.info(
  `owned generator cleanup measurements in milliseconds: ${cleanupMilliseconds.join(', ')}`,
);
afterAll(async () => {
  await sibling.close();
  for (const fixture of fixtures) rmSync(fixture, { recursive: true, force: true });
});

test('B serves and completes queued work while retaining the same artifact after each interruption', () => {
  expect(siblingChecks).toHaveLength(4);
  expect(siblingChecks.map((check) => check.status)).toEqual([200, 200, 200, 200]);
  expect(siblingChecks.map((check) => check.result)).toEqual([
    'completed',
    'completed',
    'completed',
    'completed',
  ]);
  expect(new Set(siblingChecks.map((check) => check.digest)).size).toBe(1);
});

test('a killed generator owner can retire its verified build group twice', () => {
  expect(response).toBe('building');
  expect(closed).toBe(true);
  expect(existsSync(join(cinder, '.generate-lock'))).toBe(false);
  expect(existsSync(join(cinder, 'build-url'))).toBe(true);
  expect(existsSync(join(main.tokens, 'finished'))).toBe(true);
});

test('a killed owner during the tokens step retires the lease and never starts Cinder', () => {
  expect(tokensResponse).toBe('building');
  expect(tokensClosed).toBe(true);
  expect(existsSync(join(interruptedTokens.cinder, '.generate-lock'))).toBe(false);
  expect(existsSync(join(interruptedTokens.cinder, 'should-not-run'))).toBe(false);
});

test('a killed owner before group registration never starts the generator', () => {
  expect(gatePid).toBeGreaterThan(0);
  expect(isProcessAlive(gatePid)).toBe(false);
  expect(existsSync(join(pre.tokens, 'should-not-run'))).toBe(false);
  expect(existsSync(join(preCinder, 'should-not-run'))).toBe(false);
  expect(existsSync(join(preCinder, '.generate-lock'))).toBe(false);
});

test('a killed owner before lease publication leaves only a verifiable staged record', () => {
  expect(pendingBefore).toBe(1);
  expect(pendingAfter).toBe(0);
  expect(existsSync(join(unpublished.tokens, 'should-not-run'))).toBe(false);
  expect(existsSync(join(unpublishedCinder, 'should-not-run'))).toBe(false);
  expect(existsSync(join(unpublishedCinder, '.generate-lock'))).toBe(false);
});
