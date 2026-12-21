import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { defaultChildEnvironment } from './environment-configuration.ts';
import { CodexHostUnavailableError } from './errors.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

/** What looking for an installed Codex found. Only `ready` may be started. */
export type CodexExecutableResolution =
  | { readonly status: 'ready'; readonly executable: string; readonly version: string }
  | {
      readonly status: 'incompatible';
      readonly executable: string;
      readonly version: string | undefined;
    }
  | { readonly status: 'missing' };

export interface LocateCodexExecutableOptions {
  /**
   * Absolute paths to try, in order of preference. An entry that is `undefined` is skipped, so a
   * caller can pass a lookup that found nothing. A relative path is a `TypeError`: the host
   * names the installation it means.
   */
  readonly candidates: readonly (string | undefined)[];
  /** The release to require. */
  readonly release?: string;
  /** Reads the version a binary reports. Defaults to running it with `--version`. */
  readonly probe?: (executable: string) => Promise<string | undefined>;
  /** Whether a path is an executable file. Defaults to a filesystem check that runs nothing. */
  readonly isExecutable?: (executable: string) => Promise<boolean>;
}

/** The release in `codex --version`'s output (`codex-cli <version>`), or `undefined` for anything else. */
export function parseCodexVersionOutput(output: string): string | undefined {
  return /^codex-cli\s+(\d+\.\d+\.\d+[\w.+-]*)\s*$/u.exec(output)?.[1];
}

/** Runs `executable --version`, the only thing it ever executes, with no credential in its environment. */
export function probeCodexVersion(executable: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        executable,
        ['--version'],
        { env: defaultChildEnvironment(), timeout: 3000, maxBuffer: 64 * 1024, windowsHide: true },
        (error, stdout) => resolve(error === null ? parseCodexVersionOutput(stdout) : undefined),
      );
    } catch {
      resolve(undefined);
    }
  });
}

async function isExecutableFile(executable: string): Promise<boolean> {
  try {
    await access(executable, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds an explicitly installed Codex of the pinned release. A candidate that is not an
 * executable file runs nothing. One that is runs only `--version`; no App Server or daemon child
 * starts here. The first candidate at the release wins; otherwise the first runnable one is
 * reported as `incompatible`.
 */
export async function locateCodexExecutable(
  options: LocateCodexExecutableOptions,
): Promise<CodexExecutableResolution> {
  const candidates = options.candidates.filter(
    (candidate): candidate is string => candidate !== undefined,
  );
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) {
      throw new TypeError('A Codex executable candidate must be an absolute path.');
    }
  }
  const release = options.release ?? PINNED_CODEX_VERSION;
  const probe = options.probe ?? probeCodexVersion;
  const isExecutable = options.isExecutable ?? isExecutableFile;
  let incompatible: CodexExecutableResolution | undefined;
  for (const executable of new Set(candidates)) {
    if (!(await isExecutable(executable))) continue;
    const version = await probe(executable);
    if (version === release) return { status: 'ready', executable, version };
    incompatible ??= { status: 'incompatible', executable, version };
  }
  return incompatible ?? { status: 'missing' };
}

/** The executable of a `ready` resolution; any other throws `CodexHostUnavailableError` before anything spawns. */
export function requirePinnedCodex(resolution: CodexExecutableResolution): {
  readonly executable: string;
  readonly version: string;
} {
  if (resolution.status === 'ready') {
    return { executable: resolution.executable, version: resolution.version };
  }
  if (resolution.status === 'missing') {
    throw new CodexHostUnavailableError('executable-missing', 'Codex is not installed.');
  }
  throw new CodexHostUnavailableError(
    'version-mismatch',
    `The installed Codex is ${resolution.version ?? 'of an unreadable version'}, not the pinned release.`,
  );
}
