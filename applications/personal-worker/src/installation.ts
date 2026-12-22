/**
 * The installation home and its `installation.json`: versioned metadata that holds no secret. A
 * secret, or a reference to one, belongs in a file of its own; this format refuses unknown fields.
 */
import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { CommandFailure, errorCode, exitCodes } from './failure.ts';
import { acquireGuard, type GuardOptions } from './instance-guard.ts';
import { isStagedFileName, publishExclusively, readPrivateFile } from './private-file.ts';

const installationFileName = 'installation.json';
export const instanceGuardFileName = 'instance.lock';
/** Serializes first initializations under the default root, so two cannot create two homes. */
const initializationGuardFileName = 'initialization.lock';

export type Installation = {
  readonly version: 1;
  readonly installationId: string;
  readonly createdAt: string;
  /** The home's real absolute path. A moved or copied home is refused. */
  readonly home: string;
};

/** The environment values that choose a home. */
export type HomeEnvironment = {
  readonly HOME?: string | undefined;
  readonly CORVIDAE_WORKER_HOME?: string | undefined;
};

export type HomeSelection =
  | { readonly kind: 'explicit'; readonly path: string }
  | { readonly kind: 'default'; readonly root: string };

export type InitializeOptions = GuardOptions & {
  /** Runs after a home is inspected and before it is created or tightened. For tests. */
  readonly beforeCreate?: () => void | Promise<void>;
  /** Runs after an installation is prepared and before it is published. For tests. */
  readonly beforePublish?: () => void | Promise<void>;
};

export type InitializeResult = { readonly installation: Installation; readonly created: boolean };

/**
 * `--home`, then `CORVIDAE_WORKER_HOME`, then the default root `~/.corvidae/worker`, where each
 * installation has its own directory. An empty variable counts as unset.
 */
export function selectHome(
  flag: string | undefined,
  environment: HomeEnvironment,
  currentDirectory: string,
  userHomeDirectory: () => string,
): HomeSelection {
  const explicit = flag ?? (environment.CORVIDAE_WORKER_HOME || undefined);
  if (explicit !== undefined)
    return { kind: 'explicit', path: resolve(currentDirectory, explicit) };
  const userHome = environment.HOME || userHomeDirectory();
  return { kind: 'default', root: resolve(currentDirectory, userHome, '.corvidae', 'worker') };
}

/**
 * The exact bytes of a version 1 `installation.json`.
 *
 * @internal Exported for the golden-fixture test.
 */
export function serializeInstallation(installation: Installation): string {
  const { version, installationId, createdAt, home } = installation;
  return `${JSON.stringify({ version, installationId, createdAt, home }, null, 2)}\n`;
}

const installationIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isCanonicalInstant(value: string): boolean {
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}

/**
 * Reads a version 1 record, refusing anything else. Only the file's own fields are read.
 *
 * @internal Exported for the golden-fixture test.
 */
export function parseInstallation(path: string, text: string): Installation {
  const invalid = (reason: string) =>
    new CommandFailure(`${path} ${reason}. It was left as it is.`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message quotes the file, so it is dropped.
    throw invalid('is not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw invalid('is not a JSON object');
  const own = new Map<string, unknown>(Object.entries(value));
  const version = own.get('version');
  if (typeof version === 'number' && Number.isInteger(version) && version > 1)
    throw invalid('was written by a newer version of corvidae-worker');
  const installationId = own.get('installationId');
  const createdAt = own.get('createdAt');
  const home = own.get('home');
  if (
    own.size !== 4 ||
    version !== 1 ||
    typeof installationId !== 'string' ||
    !installationIdPattern.test(installationId) ||
    typeof createdAt !== 'string' ||
    !isCanonicalInstant(createdAt) ||
    typeof home !== 'string' ||
    !isAbsolute(home)
  )
    throw invalid('is not a valid version 1 installation');
  return { version, installationId, createdAt, home };
}

function unreadable(path: string, error: unknown): CommandFailure {
  return new CommandFailure(`${path} cannot be read (${errorCode(error) ?? 'unknown error'}).`);
}

/** The entry at `path` itself, or `undefined` when nothing is there. */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw unreadable(path, error);
  }
}

function namesIn(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    throw unreadable(directory, error);
  }
}

/** The names in `home`, or `undefined` when it does not exist. A link or a file is refused. */
function listHome(home: string): string[] | undefined {
  const entry = entryAt(home);
  if (entry === undefined) return undefined;
  if (entry.isSymbolicLink()) throw new CommandFailure(`${home} is a symbolic link.`);
  if (!entry.isDirectory()) throw new CommandFailure(`${home} is not a directory.`);
  return namesIn(home);
}

/** The installation in `home`, or `undefined` when there is none. Writes nothing. */
export function readInstallation(home: string): Installation | undefined {
  if (listHome(home) === undefined) return undefined;
  const path = join(home, installationFileName);
  const text = readPrivateFile(path);
  if (text === undefined) return undefined;
  const installation = parseInstallation(path, text);
  if (installation.home !== realpathSync.native(home))
    throw new CommandFailure(
      `${path} records a different home; a moved or copied installation is not supported.`,
    );
  return installation;
}

/** The homes under the default root that hold an `installation.json`. */
function discoverHomes(root: string): string[] {
  if (entryAt(root) === undefined) return [];
  return namesIn(root)
    .map((name) => join(root, name))
    .filter((home) => {
      try {
        lstatSync(join(home, installationFileName));
        return true;
      } catch (error) {
        if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return false;
        throw unreadable(home, error);
      }
    });
}

/** The one home under the default root, or `undefined` when there is none. Never guesses. */
export function findDefaultHome(root: string): string | undefined {
  const homes = discoverHomes(root);
  if (homes.length > 1)
    throw new CommandFailure(
      `${root} holds ${homes.length} installations; name one with --home <path>.`,
      exitCodes.usage,
    );
  return homes[0];
}

async function initializeHome(
  home: string,
  installationId: string,
  options: InitializeOptions,
): Promise<InitializeResult> {
  const names = listHome(home);
  if (names !== undefined) {
    if (names.includes(installationFileName)) {
      const installation = readInstallation(home);
      if (installation !== undefined) return { installation, created: false };
    } else if (!names.every((name) => isStagedFileName(name, installationFileName))) {
      // Anything else here is someone's data, such as another tool's home.
      throw new CommandFailure(`${home} is not empty and holds no installation.`);
    }
  }
  await options.beforeCreate?.();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Checked again: the path could have become a link since it was listed.
  listHome(home);
  chmodSync(home, 0o700);
  const prepared: Installation = {
    version: 1,
    installationId,
    createdAt: new Date().toISOString(),
    home: realpathSync.native(home),
  };
  await options.beforePublish?.();
  const created = publishExclusively(
    join(home, installationFileName),
    serializeInstallation(prepared),
  );
  const installation = created ? prepared : readInstallation(home);
  if (installation === undefined)
    throw new CommandFailure(`${home} changed while it was being initialized.`);
  return { installation, created };
}

/** Creates the installation, or returns the one already there without writing. */
export async function initialize(
  selection: HomeSelection,
  options: InitializeOptions = {},
): Promise<InitializeResult> {
  if (selection.kind === 'explicit')
    return initializeHome(selection.path, crypto.randomUUID(), options);
  const { root } = selection;
  const existing = findDefaultHome(root);
  if (existing !== undefined) return initializeHome(existing, crypto.randomUUID(), options);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const guard = await acquireGuard(join(root, initializationGuardFileName), options);
  try {
    const installationId = crypto.randomUUID();
    const home = findDefaultHome(root) ?? join(root, installationId);
    return await initializeHome(home, installationId, options);
  } finally {
    await guard.release();
  }
}
