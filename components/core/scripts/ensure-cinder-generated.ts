// Cinder's generated files (the token artifacts the tokens workspace writes, and Cinder's `.metadata/`)
// are not in version control, and `components/core/src/index.ts` imports them. Turborepo orders every task after Cinder's
// `metadata` task (`scripts/cinder-generated-consumers.test.ts` enforces it), but a path that
// bypasses Turbo (a Playwright web server, a design-review capture, a `bun test` run inside a
// Cinder folder) has to make sure the files exist itself. They call `ensureCinderGenerated()`.
//
// It does nothing while producer receipts match the current input and output contents, and otherwise runs
// the tokens workspace's `metadata` script (the token seed and the token generator) and then
// Cinder's own with `--families` (each Cinder family workspace's component artifacts, found by
// `findFamilyDirectories`, then Cinder's with the families' copied in, in one process) once, under
// a lock, so parallel test workers do not each regenerate.
//
// Cinder owns this file: it lives beside the component generator it watches. The repository-wide
// pieces it uses (the process lease, the process group and the environment) stay at the repository
// root. Each workspace is found by its package name, never by its directory.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  cinderExampleRoots,
  familyPackageRoots,
} from '../../../packages/component-tooling/scripts/lib/component-families.ts';
import {
  componentProducerInputs,
  createProducerSnapshot,
  metadataOutputs,
  producerReceiptPath,
  tokenProducerInputs,
  tokenProducerOutputs,
} from '../../../packages/component-tooling/scripts/lib/producer-inputs.ts';
import {
  collectionProofFast,
  collectionProofFresh,
  producerReceiptFresh,
} from '../../../packages/component-tooling/scripts/lib/producer-receipt.ts';
import {
  acquireOwnedProcessLease,
  OwnedProcessGroupUnverifiedError,
  runOwnedProcessGroup,
} from '../../../packages/process-lease/src/index.ts';
import { rootScriptEnvironment } from '../../../scripts/environment-configuration.ts';
import { TOKENS_GENERATED_OUTPUTS } from '../../tokens/scripts/tokens/generated-outputs.ts';

/** A workspace sits two directories below the repository root, and this file sits in its `scripts`. */
const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../..');

/** The name that identifies the Cinder workspace, whatever directory it lives in. */
export const CINDER_PACKAGE_NAME = '@lostgradient/cinder';
/** The name that identifies the tokens workspace, whatever directory it lives in. */
export const TOKENS_PACKAGE_NAME = '@lostgradient/tokens';

/** A manifest as an object, or `undefined` when the file is missing, unreadable or not an object. */
function readManifest(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    // A directory without a readable manifest is not a workspace.
    return undefined;
  }
}

/** Each workspace the root `package.json` lists, by package name. */
function workspaceInventory(root: string) {
  const manifests = new Map<string, Record<string, unknown> | undefined>();
  const manifest = (path: string) => {
    if (!manifests.has(path)) manifests.set(path, readManifest(path));
    return manifests.get(path);
  };
  const listed = manifest(join(root, 'package.json'))?.['workspaces'];
  const patterns = Array.isArray(listed)
    ? listed.filter((pattern): pattern is string => typeof pattern === 'string')
    : [];
  const directories = new Map<string, string>();
  for (const pattern of patterns) {
    for (const path of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })) {
      const name = manifest(join(root, path))?.['name'];
      if (typeof name === 'string' && !directories.has(name)) {
        directories.set(name, dirname(join(root, path)));
      }
    }
  }
  return { directories, manifest };
}

/**
 * The directory of the workspace named `packageName` below `root`: the workspaces are the ones the
 * root `package.json` lists, and the one with that package name is the one.
 */
function findWorkspaceDirectory(
  root: string,
  packageName: string,
  workspaces = workspaceInventory(root).directories,
): string {
  const directory = workspaces.get(packageName);
  if (directory !== undefined) return directory;
  throw new Error(
    `No workspace named ${packageName} is listed in the workspaces of ${join(root, 'package.json')}.`,
  );
}

/** The directory of the workspace named `@lostgradient/cinder`. */
export function findCinderDirectory(root: string): string {
  return findWorkspaceDirectory(root, CINDER_PACKAGE_NAME);
}

/** The directory of the workspace named `@lostgradient/tokens`. */
function findTokensDirectory(root: string): string {
  return findWorkspaceDirectory(root, TOKENS_PACKAGE_NAME);
}

/**
 * The directories of Cinder's family workspaces: each workspace Cinder depends on whose `metadata`
 * script generates component artifacts. Cinder's own metadata copies theirs, so they generate first.
 */
function findFamilyDirectories(
  root: string,
  cinder: string,
  inventory = workspaceInventory(root),
): string[] {
  const dependencies = inventory.manifest(join(cinder, 'package.json'))?.['dependencies'];
  const names = Object.entries(
    typeof dependencies === 'object' && dependencies !== null ? dependencies : {},
  )
    .filter(([, range]) => typeof range === 'string' && range.startsWith('workspace:'))
    .map(([name]) => name);
  return names
    .flatMap((name) => inventory.directories.get(name) ?? [])
    .filter((directory) => {
      const scripts = inventory.manifest(join(directory, 'package.json'))?.['scripts'];
      const metadata =
        typeof scripts === 'object' && scripts !== null
          ? (scripts as Record<string, unknown>)['metadata']
          : undefined;
      return typeof metadata === 'string' && metadata.includes('generate-component-artifacts');
    })
    .toSorted();
}

/** The generated outputs, relative to the Cinder package. The tokens workspace's outputs are `TOKENS_GENERATED_OUTPUTS`. */
export const CINDER_GENERATED_OUTPUTS = [
  '.metadata/components.json',
  '.metadata/guidance.json',
  '.metadata/token-readers.json',
  '.metadata/decisions.json',
];

/** The generated outputs of each family workspace: core's `metadata` task alone writes the guidance. */
export { TOKENS_GENERATED_OUTPUTS };

export interface EnsureOptions {
  /** The repository root; tests point it at a fixture. */
  root?: string;
  /** Runs the generator; tests replace it. Returns the exit code. */
  generate?: (cinder: string) => number | Promise<number>;
  /** Send the generator's output to standard error when standard output is an artifact. */
  stdout?: 'inherit' | number;
  /** Test seam before a child identity is recorded. */
  beforeRegistration?: (pid: number) => void | Promise<void>;
  /** Test seam after staging the owner and before publishing its lease. */
  beforeLeasePublication?: () => void | Promise<void>;
}

/** Prepare the token artifacts needed by consumers that do not read the component catalog. */
export async function ensureTokensGenerated(options: EnsureOptions = {}): Promise<boolean> {
  const root = options.root ?? REPOSITORY_ROOT;
  const cinder = findCinderDirectory(root);
  const tokens = findTokensDirectory(root);
  const stale = () =>
    !producerReceiptFresh(
      root,
      producerReceiptPath(tokens),
      tokenProducerInputs(root, tokens),
      tokenProducerOutputs(tokens),
    );
  if (!stale()) return false;
  const lease = await acquireOwnedProcessLease(
    join(cinder, '.generate-lock'),
    root,
    'Cinder metadata',
    options.beforeLeasePublication,
  );
  let safeToRelease = true;
  try {
    if (!stale()) return false;
    const code =
      options.generate === undefined
        ? await runOwnedProcessGroup({
            command: [process.execPath, 'run', 'metadata'],
            cwd: tokens,
            environment: { ...rootScriptEnvironment() },
            token: lease.token,
            stdout: options.stdout ?? 'inherit',
            register: async (pid) => {
              await options.beforeRegistration?.(pid);
              await lease.recordProcessGroup(pid);
            },
          })
        : await options.generate(tokens);
    if (code !== 0) throw new Error('Token metadata generation failed.');
    return true;
  } catch (error) {
    if (error instanceof OwnedProcessGroupUnverifiedError) safeToRelease = false;
    throw error;
  } finally {
    if (safeToRelease) await lease.release();
  }
}

/** Why the generated files need regenerating, or `undefined` when they are present and fresh. */
export function cinderGeneratedStaleness(cinder: string): string | undefined {
  try {
    return checkedCinderGeneratedStaleness(cinder);
  } catch {
    return 'producer inputs or outputs are missing or unreadable';
  }
}

function checkedCinderGeneratedStaleness(
  cinder: string,
  snapshot = createProducerSnapshot(),
): string | undefined {
  const root = resolve(cinder, '..', '..');
  const tokens = findTokensDirectory(root);
  const families = findFamilyDirectories(root, cinder);
  const tokenInputs = tokenProducerInputs(root, tokens, snapshot);
  if (
    !producerReceiptFresh(
      root,
      producerReceiptPath(tokens),
      tokenInputs,
      tokenProducerOutputs(tokens),
      snapshot,
    )
  ) {
    return 'token producer evidence is missing or stale';
  }
  for (const family of families) {
    if (
      !producerReceiptFresh(
        root,
        producerReceiptPath(family),
        componentProducerInputs(root, family, false, tokens, snapshot),
        metadataOutputs(family, snapshot),
        snapshot,
      )
    ) {
      return `${relative(root, family)} producer evidence is missing or stale`;
    }
  }
  if (
    !producerReceiptFresh(
      root,
      producerReceiptPath(cinder),
      componentProducerInputs(root, cinder, true, tokens, snapshot),
      metadataOutputs(cinder, snapshot),
      snapshot,
    )
  ) {
    return 'Cinder producer evidence is missing or stale';
  }
  return undefined;
}

function warmCinderGeneratedStaleness(cinder: string): string | undefined {
  try {
    const root = resolve(cinder, '..', '..');
    const tokens = findTokensDirectory(root);
    const families = findFamilyDirectories(root, cinder);
    const snapshot = createProducerSnapshot();
    const paths = new Set([
      ...tokenProducerInputs(root, tokens, snapshot),
      ...tokenProducerOutputs(tokens),
      producerReceiptPath(tokens),
      ...families.flatMap((family) => [
        ...componentProducerInputs(root, family, false, tokens, snapshot),
        ...metadataOutputs(family, snapshot),
        producerReceiptPath(family),
      ]),
      ...componentProducerInputs(root, cinder, true, tokens, snapshot),
      ...metadataOutputs(cinder, snapshot),
    ]);
    for (const path of [
      join(root, 'turbo.json'),
      join(cinder, 'scripts/ensure-cinder-generated.ts'),
    ]) {
      if (existsSync(path)) paths.add(path);
    }
    if (collectionProofFresh(root, producerReceiptPath(cinder), [...paths])) return undefined;
    return checkedCinderGeneratedStaleness(cinder, snapshot);
  } catch {
    return cinderGeneratedStaleness(cinder);
  }
}

/** Generate Cinder's ignored files when one is missing or stale. Returns whether it generated. */
export async function ensureCinderGenerated(options: EnsureOptions = {}): Promise<boolean> {
  const { generate, stdout, beforeRegistration, beforeLeasePublication } = options;
  const root = options.root ?? REPOSITORY_ROOT;
  const environment = { ...rootScriptEnvironment() };
  const inventory = workspaceInventory(root);
  const cinder = findWorkspaceDirectory(root, CINDER_PACKAGE_NAME, inventory.directories);
  try {
    const tokens = findWorkspaceDirectory(root, TOKENS_PACKAGE_NAME, inventory.directories);
    const families = familyPackageRoots(cinder, undefined, inventory.manifest);
    if (
      JSON.stringify(families.toSorted()) ===
        JSON.stringify(findFamilyDirectories(root, cinder, inventory)) &&
      (await collectionProofFast(root, producerReceiptPath(cinder), {
        core: [cinder],
        tokens: [tokens],
        families,
        examples: cinderExampleRoots(cinder),
      }))
    )
      return false;
  } catch {
    // The detailed check reports stale producer state.
  }
  if (warmCinderGeneratedStaleness(cinder) === undefined) return false;
  const lease = await acquireOwnedProcessLease(
    join(cinder, '.generate-lock'),
    root,
    'Cinder metadata',
    beforeLeasePublication,
  );
  let safeToRelease = true;
  try {
    // Another process may have generated while this one waited for the lock.
    const reason = cinderGeneratedStaleness(cinder);
    if (reason === undefined) return false;
    // Cinder's component artifacts read the token registry, so the tokens workspace generates first.
    let code = 0;
    if (generate === undefined) {
      // Cinder's run writes each family's metadata too (`--families`), in one process.
      const tokens = findTokensDirectory(root);
      const tokenFresh = producerReceiptFresh(
        root,
        producerReceiptPath(tokens),
        tokenProducerInputs(root, tokens),
        tokenProducerOutputs(tokens),
      );
      const commands: Array<readonly [string, readonly string[]]> = [
        ...(tokenFresh ? [] : [[tokens, ['run', 'metadata']] as const]),
        [cinder, ['run', 'metadata', '--families', '--stale-families']],
      ];
      for (const [directory, command] of commands) {
        code = await runOwnedProcessGroup({
          command: [process.execPath, ...command],
          cwd: directory,
          environment,
          token: lease.token,
          stdout: stdout ?? 'inherit',
          register: async (pid) => {
            await beforeRegistration?.(pid);
            await lease.recordProcessGroup(pid);
          },
        });
        if (code !== 0) break;
      }
    } else {
      code = await generate(cinder);
    }
    if (code !== 0)
      throw new Error(`Cinder's metadata task failed (${reason}); run it and read its output.`);
    return true;
  } catch (error) {
    if (error instanceof OwnedProcessGroupUnverifiedError) safeToRelease = false;
    throw error;
  } finally {
    if (safeToRelease) await lease.release();
  }
}

if (import.meta.main) await ensureCinderGenerated();
