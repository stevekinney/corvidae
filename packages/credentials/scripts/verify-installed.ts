/**
 * The installed-package check of `@lostgradient/credentials` (COR-3240): a Node consumer and a Bun
 * consumer outside the repository compile one allowed and one denied operation through the public
 * `./outbound` entry, and run them.
 *
 * Run by itself, it checks the published packages instead: it installs the given versions from npm
 * outside the repository, counts the copies of Credentials and imports its entries (COR-3695). It
 * exits 1 when a check fails and 2 for wrong arguments.
 *
 * Usage: `bun packages/credentials/scripts/verify-installed.ts --registry --credentials <version>
 * --mcp <version> --backchannel <version>`
 */
import { $ } from 'bun';
import { deepStrictEqual } from 'node:assert';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { catalog } from '../../../package.json';
import { addWithBun, compileConsumer } from '../../../scripts/agent-library-consumer.ts';

const fixture = `
import {
  createOutboundCredentials,
  type OutboundCredentialStore,
} from '@lostgradient/credentials/outbound';

const records = new Map<string, { value: unknown; revision: string }>();
const store: OutboundCredentialStore = {
  read: async (key) => records.get(key),
  write: async (key, value, expected) => {
    if (records.get(key)?.revision !== expected) return { ok: false, reason: 'conflict' };
    const revision = String(Number(expected ?? 0) + 1);
    records.set(key, { value, revision });
    return { ok: true, revision };
  },
};

const scope = {
  ownerId: 'user-1',
  workspaceId: 'workspace-1',
  provider: 'provider',
  connectionId: 'one',
};
let granted = true;
const credentials = createOutboundCredentials({
  store,
  resolveGrant: async (asked) => (granted ? asked : null),
});

let uses = 0;
const use = async (secret: string) => {
  uses += 1;
  return secret === 'throwaway';
};
const saved = await credentials.save(scope, { secret: 'throwaway' });
const allowed = await credentials.withCredential(scope, use);
granted = false;
const denied = await credentials.withCredential(scope, use);

console.log(
  JSON.stringify([
    saved.ok ? 'saved' : 'refused:' + saved.code,
    allowed.ok && allowed.value ? 'allowed' : 'refused',
    denied.ok ? 'admitted' : 'denied:' + denied.code,
    'uses: ' + uses,
  ]),
);
`;

const expected = ['saved', 'allowed', 'denied:forbidden', 'uses: 1'];

/** `consumer` already holds the archives, installed with npm. */
export async function verifyInstalledCredentials(
  consumer: string,
  tarballs: readonly string[],
): Promise<void> {
  const nodeTypes = '@types/node@' + catalog['@types/node'];
  await $`npm install --ignore-scripts --no-audit --no-fund ${nodeTypes}`.cwd(consumer);
  await Bun.write(join(consumer, 'outbound.ts'), fixture);
  await compileConsumer(consumer, ['outbound.ts']);
  deepStrictEqual(await $`node out/outbound.js`.cwd(consumer).json(), expected);

  const bunConsumer = await mkdtemp(join(tmpdir(), 'corvidae-credentials-bun-'));
  try {
    await Bun.write(join(bunConsumer, 'package.json'), '{"private":true,"type":"module"}');
    await addWithBun(bunConsumer, [...tarballs, nodeTypes]);
    await Bun.write(join(bunConsumer, 'outbound.ts'), fixture);
    await compileConsumer(bunConsumer, ['outbound.ts']);
    const source = 'outbound.ts';
    deepStrictEqual(await $`bun ${source}`.cwd(bunConsumer).json(), expected);
  } finally {
    await rm(bunConsumer, { recursive: true, force: true });
  }
}

const usage = `Usage: bun packages/credentials/scripts/verify-installed.ts --registry \\
  --credentials <version> --mcp <version> --backchannel <version>
`;

const publishedEntries = [
  './sessions',
  './passkeys',
  './sql',
  './sql/d1',
  './sql/postgres',
  './browser',
];

/** Imports each specifier it is given and prints where it came from, or why it failed. */
const importProbe = `
const results = [];
for (const specifier of process.argv.slice(2)) {
  try {
    const location = import.meta.resolve(specifier);
    await import(specifier);
    results.push({ specifier, location });
  } catch (error) {
    results.push({ specifier, error: String(error) });
  }
}
console.log(JSON.stringify(results));
`;

type ImportResult = { specifier: string; location: string } | { specifier: string; error: string };

/** Installs the packages, each at its exact version, and returns what is wrong with them. */
async function verifyPublished(versions: ReadonlyMap<string, string>): Promise<string[]> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'corvidae-credentials-registry-')));
  try {
    const consumer = join(root, 'consumer');
    await mkdir(consumer);
    await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
    const packages = [...versions].map(([name, version]) => `${name}@${version}`);
    // A cache of its own sees a version published a moment ago, and no user settings sign it in. A
    // registry set for the scope would win over the general one, so both are named.
    const settings = [
      '--registry=https://registry.npmjs.org/',
      '--@lostgradient:registry=https://registry.npmjs.org/',
      `--cache=${join(root, 'cache')}`,
      `--userconfig=${join(root, 'npmrc')}`,
    ];
    await $`npm install --ignore-scripts --no-audit --no-fund ${settings} ${packages}`
      .cwd(consumer)
      .quiet();

    const problems: string[] = [];
    for (const [name, version] of versions) {
      const manifest = Bun.file(join(consumer, 'node_modules', name, 'package.json'));
      const installed = ((await manifest.json()) as { version: string }).version;
      if (installed !== version) problems.push(`${name}: asked for ${version}, got ${installed}`);
    }
    const copies = await Array.fromAsync(
      new Bun.Glob('**/node_modules/@lostgradient/credentials/package.json').scan({
        cwd: consumer,
        dot: true,
      }),
    );
    if (copies.length !== 1)
      problems.push(`${copies.length} copies of Credentials: ${copies.toSorted().join(', ')}`);

    // In a process and a folder of its own, because this file's imports find the workspace.
    await Bun.write(join(consumer, 'probe.mjs'), importProbe);
    const specifiers = publishedEntries.map(
      (entry) => '@lostgradient/credentials' + entry.slice(1),
    );
    const results = (await $`node probe.mjs ${specifiers}`
      .cwd(consumer)
      .quiet()
      .json()) as ImportResult[];
    const installed = pathToFileURL(join(consumer, 'node_modules')).href + '/';
    for (const result of results) {
      if ('error' in result) problems.push(`${result.specifier}: ${result.error}`);
      else if (!result.location.startsWith(installed))
        problems.push(`${result.specifier}: came from ${result.location}`);
    }
    return problems;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The versions the command line names, or `null` when it is not a complete request. */
function requestedVersions(): Map<string, string> | null {
  const version = { type: 'string' } as const;
  try {
    const { values } = parseArgs({
      options: {
        registry: { type: 'boolean' },
        credentials: version,
        mcp: version,
        backchannel: version,
      },
    });
    const { registry, credentials, mcp, backchannel } = values;
    if (!registry || !credentials || !mcp || !backchannel) return null;
    return new Map([
      ['@lostgradient/credentials', credentials],
      ['@lostgradient/mcp', mcp],
      ['@lostgradient/backchannel', backchannel],
    ]);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    return null;
  }
}

async function main(): Promise<number> {
  const versions = requestedVersions();
  if (!versions) {
    process.stderr.write(usage);
    return 2;
  }
  const problems = await verifyPublished(versions);
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  if (problems.length > 0) return 1;
  process.stdout.write(
    `Installed from npm, with one copy of Credentials and ${publishedEntries.length} entries imported.\n`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = await main();
