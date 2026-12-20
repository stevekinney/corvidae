import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Authoritative Linux architecture and Ubuntu release for fixture captures. */
export const REQUIRED_BASELINE_ARCHITECTURE = 'arm64';

export const REQUIRED_OS_CODENAME = 'jammy';

export const REPOSITORY_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
export const BROWSER_FIXTURES_ROOT = resolve(import.meta.dirname, '..');

/** The renderer image tag. Neutral corvidae name; the version always comes from bun.lock. */
export function dockerImageTagForPlaywrightVersion(playwrightVersion: string): string {
  return `corvidae-browser-fixtures:${playwrightVersion}-${REQUIRED_OS_CODENAME}-${REQUIRED_BASELINE_ARCHITECTURE}`;
}

/** The Playwright base image the Dockerfile builds from for a version. */
export function playwrightBaseImage(playwrightVersion: string): string {
  return `mcr.microsoft.com/playwright:v${playwrightVersion}-${REQUIRED_OS_CODENAME}`;
}

/**
 * The resolved `@playwright/test` version recorded in `bun.lock`. `package.json`
 * holds a range, so the lockfile is the only exact pin the renderer can match.
 */
export function readLockedPlaywrightVersion(lockfileText: string): string {
  const match = /"@playwright\/test": \["@playwright\/test@(\d+\.\d+\.\d+)"/.exec(lockfileText);
  if (!match?.[1]) {
    throw new Error('bun.lock does not resolve @playwright/test to an exact version.');
  }
  return match[1];
}

/** The exact Bun version pinned by the root `packageManager` field. */
export function readPinnedBunVersion(packageManifestText: string): string {
  const parsed: unknown = JSON.parse(packageManifestText);
  const field =
    typeof parsed === 'object' && parsed !== null && 'packageManager' in parsed
      ? parsed.packageManager
      : undefined;
  const match = typeof field === 'string' ? /^bun@(\d+\.\d+\.\d+)$/.exec(field) : null;
  if (!match?.[1]) {
    throw new Error(
      `packageManager must pin an exact Bun version (bun@x.y.z); got ${String(field)}`,
    );
  }
  return match[1];
}

export type RepositoryPins = { playwrightVersion: string; bunVersion: string };

/** Read both pins from the repository at `root`. */
export function readRepositoryPins(root: string = REPOSITORY_ROOT): RepositoryPins {
  return {
    playwrightVersion: readLockedPlaywrightVersion(readFileSync(resolve(root, 'bun.lock'), 'utf8')),
    bunVersion: readPinnedBunVersion(readFileSync(resolve(root, 'package.json'), 'utf8')),
  };
}

export function readOsCodename(path = '/etc/os-release'): string | undefined {
  if (!existsSync(path)) return undefined;
  const match = /^VERSION_CODENAME=(.+)$/m.exec(readFileSync(path, 'utf8'));
  return match?.[1]?.replace(/['"]/g, '').trim();
}
