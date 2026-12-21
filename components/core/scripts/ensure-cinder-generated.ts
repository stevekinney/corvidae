// Cinder's generated files (the token artifacts the tokens workspace writes, and Cinder's `.metadata/`)
// are not in version control, and `components/core/src/index.ts` imports them. Turborepo orders every task after Cinder's
// `metadata` task (`scripts/cinder-generated-consumers.test.ts` enforces it), but a path that
// bypasses Turbo (a Playwright web server, a design-review capture, a `bun test` run inside a
// Cinder folder) has to make sure the files exist itself. They call `ensureCinderGenerated()`.
//
// It does nothing while every output exists and none is older than an input, and otherwise runs
// the tokens workspace's `metadata` script (the token seed and the token generator) and then
// Cinder's own with `--families` (each Cinder family workspace's component artifacts, found by
// `findFamilyDirectories`, then Cinder's with the families' copied in, in one process) once, under
// a lock, so parallel test workers do not each regenerate.
//
// Cinder owns this file: it lives beside the component generator it watches. The repository-wide
// pieces it uses (the process lease, the process group and the environment) stay at the repository
// root. Each workspace is found by its package name, never by its directory.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  PACKAGE_RULES_FILE,
  ruleClaimRoots,
} from '../../../packages/component-tooling/scripts/lib/rule-claims.ts';
import {
  acquireOwnedProcessLease,
  OwnedProcessGroupUnverifiedError,
  runOwnedProcessGroup,
} from '../../../packages/process-lease/src/index.ts';
import { rootScriptEnvironment } from '../../../scripts/environment-configuration.ts';
import { TOKENS_GENERATED_OUTPUTS } from '../../tokens/scripts/tokens/generated-outputs.ts';

/** A workspace sits two directories below the repository root, and this file sits in its `scripts`. */
const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../..');

/** The settled-decisions ledger `.metadata/decisions.json` is written from, beside the workspaces. */
const DECISIONS_LEDGER_FILE = 'ui.decisions.json';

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
function workspaceDirectories(root: string): Map<string, string> {
  const listed = readManifest(join(root, 'package.json'))?.['workspaces'];
  const patterns = Array.isArray(listed)
    ? listed.filter((pattern): pattern is string => typeof pattern === 'string')
    : [];
  const directories = new Map<string, string>();
  for (const pattern of patterns) {
    for (const manifest of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })) {
      const name = readManifest(join(root, manifest))?.['name'];
      if (typeof name === 'string' && !directories.has(name)) {
        directories.set(name, dirname(join(root, manifest)));
      }
    }
  }
  return directories;
}

/**
 * The directory of the workspace named `packageName` below `root`: the workspaces are the ones the
 * root `package.json` lists, and the one with that package name is the one.
 */
function findWorkspaceDirectory(root: string, packageName: string): string {
  const directory = workspaceDirectories(root).get(packageName);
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
function findFamilyDirectories(root: string, cinder: string): string[] {
  const dependencies = readManifest(join(cinder, 'package.json'))?.['dependencies'];
  const names = Object.entries(
    typeof dependencies === 'object' && dependencies !== null ? dependencies : {},
  )
    .filter(([, range]) => typeof range === 'string' && range.startsWith('workspace:'))
    .map(([name]) => name);
  const workspaces = workspaceDirectories(root);
  return names
    .flatMap((name) => workspaces.get(name) ?? [])
    .filter((directory) => {
      const scripts = readManifest(join(directory, 'package.json'))?.['scripts'];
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
const FAMILY_GENERATED_OUTPUTS = ['.metadata/components.json'];

export { TOKENS_GENERATED_OUTPUTS };

const SKIPPED = new Set(['node_modules', '.metadata', '.types', '.turbo', 'coverage']);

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

function newestInput(directory: string, outputs: ReadonlySet<string>): number {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestInput(path, outputs));
    else if (entry.isFile() && !outputs.has(path) && !/\.test\.[cm]?[jt]s$/.test(entry.name)) {
      // A fixture can disappear between listing and reading its modification time.
      const input = statSync(path, { throwIfNoEntry: false });
      if (input !== undefined) newest = Math.max(newest, input.mtimeMs);
    }
  }
  return newest;
}

/** Prepare the token artifacts needed by consumers that do not read the component catalog. */
export async function ensureTokensGenerated(options: EnsureOptions = {}): Promise<boolean> {
  const root = options.root ?? REPOSITORY_ROOT;
  const cinder = findCinderDirectory(root);
  const tokens = findTokensDirectory(root);
  const outputs = TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path));
  const stale = () => {
    const times = outputs.map((path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs);
    if (times.some((time) => time === undefined)) return true;
    const excluded = new Set(outputs);
    return (
      Math.max(
        newestInput(join(tokens, 'src'), excluded),
        newestInput(join(tokens, 'scripts'), excluded),
      ) > Math.min(...times.map((time) => time ?? Infinity))
    );
  };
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
  const root = resolve(cinder, '..', '..');
  const tooling = join(root, 'packages/component-tooling');
  const tokens = findTokensDirectory(root);
  const families = findFamilyDirectories(root, cinder);
  const outputs = [
    ...TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path)),
    ...families.flatMap((family) => FAMILY_GENERATED_OUTPUTS.map((path) => join(family, path))),
    ...CINDER_GENERATED_OUTPUTS.map((path) => join(cinder, path)),
  ];
  // One read per output: a family's own `metadata` task deletes and rewrites its `.metadata/` while
  // a test of a package that does not depend on that family starts, so an output that existed a
  // moment ago can be gone by the time its modification time is read.
  const modified = outputs.map((path) => ({
    path,
    time: statSync(path, { throwIfNoEntry: false })?.mtimeMs,
  }));
  const missing = modified.find((output) => output.time === undefined);
  if (missing !== undefined) return `${relative(root, missing.path)} is missing`;
  const oldest = Math.min(...modified.map((output) => output.time ?? Infinity));
  const absolute = new Set(outputs);
  const input = Math.max(
    newestInput(join(tokens, 'src'), absolute),
    newestInput(join(tokens, 'scripts'), absolute),
    newestInput(join(cinder, 'src'), absolute),
    newestInput(join(cinder, 'scripts'), absolute),
    newestInput(join(tooling, 'scripts'), absolute),
    newestInput(join(tooling, 'src'), absolute),
    ...families.map((family) => newestInput(join(family, 'src'), absolute)),
    // The guidance `.metadata/guidance.json` carries is read from these too.
    ...[join(cinder, 'documentation'), join(cinder, 'README.md')]
      .filter((path) => existsSync(path))
      .map((path) =>
        statSync(path).isDirectory() ? newestInput(path, absolute) : statSync(path).mtimeMs,
      ),
    // The tokens a component's stylesheets read (`.metadata/token-readers.json`) include those of
    // the foundation partials its markup names, which sit beside core in the foundation workspace.
    ...[join(dirname(cinder), 'foundation', 'src', 'styles')]
      .filter((path) => existsSync(path))
      .map((path) => newestInput(path, absolute)),
    // `.metadata/decisions.json` is the settled-decisions ledger, which sits beside core's workspace.
    ...[join(dirname(cinder), DECISIONS_LEDGER_FILE)]
      .filter((path) => existsSync(path))
      .map((path) => statSync(path).mtimeMs),
    // The manifest's package-level rule claims come from `rules.meta.json` at the root of core and of
    // each workspace it vendors. A workspace with none is normal, so only the ones that exist count.
    ...ruleClaimRoots(cinder, true)
      .map((directory) => join(directory, PACKAGE_RULES_FILE))
      .filter((path) => existsSync(path))
      .map((path) => statSync(path).mtimeMs),
    ...[
      join(tokens, 'package.json'),
      join(cinder, 'package.json'),
      ...families.map((family) => join(family, 'package.json')),
      join(tooling, 'package.json'),
      join(root, 'package.json'),
      join(root, 'bun.lock'),
    ].map((path) => statSync(path).mtimeMs),
  );
  return input > oldest ? 'an input is newer than the oldest output' : undefined;
}

/** Generate Cinder's ignored files when one is missing or stale. Returns whether it generated. */
export async function ensureCinderGenerated(options: EnsureOptions = {}): Promise<boolean> {
  const { generate, stdout, beforeRegistration, beforeLeasePublication } = options;
  const root = options.root ?? REPOSITORY_ROOT;
  const environment = { ...rootScriptEnvironment() };
  const cinder = findCinderDirectory(root);
  if (cinderGeneratedStaleness(cinder) === undefined) return false;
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
      for (const [directory, command] of [
        [findTokensDirectory(root), ['run', 'metadata']],
        [cinder, ['run', 'metadata', '--families']],
      ] as const) {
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
