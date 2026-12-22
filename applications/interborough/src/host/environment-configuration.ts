import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { BungalowEnvironment } from '@lostgradient/bungalow';

import { accessTeamName } from './access-assertion.ts';

/** The port the host listens on when `INTERBOROUGH_PORT` is not set. */
export const DEFAULT_PORT = 7234;

/** The environment variable that overrides {@link DEFAULT_PORT}. */
export const PORT_VARIABLE = 'INTERBOROUGH_PORT';

/** Where `bun scripts/build.ts` writes the application: `build/` at the package root. */
export const DEFAULT_BUILD_DIRECTORY = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'build',
);

/** The environment variable that names the directory holding the built application, in place of `build/`. */
export const BUILD_DIRECTORY_VARIABLE = 'INTERBOROUGH_BUILD_DIRECTORY';

/**
 * The process environment, which the host reads for `INTERBOROUGH_HOME` (through Bungalow), for
 * `INTERBOROUGH_PORT`, for `INTERBOROUGH_BUILD_DIRECTORY`, and for `INTERBOROUGH_PUBLIC_ORIGIN`. This is the only module in the application's source that touches
 * `process.env`; everything else receives an environment as a value, which is also how tests
 * inject one.
 */
export function processEnvironment(): BungalowEnvironment {
  return process.env;
}

/**
 * The port named by `INTERBOROUGH_PORT`, or {@link DEFAULT_PORT} when it is unset or empty. `0`
 * asks the operating system for a free port. Anything that is not a whole number from 0 to 65535
 * is an error rather than a silent fallback: a mistyped port that quietly became the default would
 * leave a second host on the wrong port.
 */
export function resolvePort(environment: BungalowEnvironment): number {
  const raw = environment[PORT_VARIABLE];
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port > 65_535) {
    throw new Error(`${PORT_VARIABLE} must be a whole number from 0 to 65535 (got "${raw}").`);
  }
  return port;
}

/**
 * The directory the built application is served from: the one `INTERBOROUGH_BUILD_DIRECTORY` names
 * (a relative path is taken from the working directory), or {@link DEFAULT_BUILD_DIRECTORY} when
 * it is unset or empty. The entries (`serve.ts`, `dev.ts`) and the supervisor read the same
 * variable, so `start` checks for the build it will serve.
 */
export function resolveBuildDirectory(environment: BungalowEnvironment): string {
  const raw = environment[BUILD_DIRECTORY_VARIABLE];
  return raw === undefined || raw === '' ? DEFAULT_BUILD_DIRECTORY : resolve(raw);
}

/**
 * The environment variable that names the public origin a reverse proxy serves the host's public
 * paths at, such as `https://agents.example.com`: A2A and a trigger's `POST /triggers/<workflow>`
 * (COR-1904, COR-2169). Unset, the host is reachable on loopback only.
 */
export const PUBLIC_ORIGIN_VARIABLE = 'INTERBOROUGH_PUBLIC_ORIGIN';

/**
 * The name {@link PUBLIC_ORIGIN_VARIABLE} had until COR-2169, which said A2A. The host refuses it,
 * rather than reading it, so an operator who still sets it learns the name changed.
 */
export const RENAMED_PUBLIC_ORIGIN_VARIABLE = 'INTERBOROUGH_A2A_PUBLIC_ORIGIN';

/** `1` turns hosted mode on (`--hosted`, COR-2273); unset, empty or `0` leaves it off. */
export const HOSTED_VARIABLE = 'INTERBOROUGH_HOSTED';

/**
 * The HTTPS origin the whole host is served at in hosted mode (`--public-origin`). It is not
 * {@link PUBLIC_ORIGIN_VARIABLE}, which admits only A2A, assets and triggers.
 */
export const HOSTED_ORIGIN_VARIABLE = 'INTERBOROUGH_HOSTED_ORIGIN';

/** The Cloudflare Access team, as a name or `<name>.cloudflareaccess.com`. */
export const ACCESS_TEAM_DOMAIN_VARIABLE = 'INTERBOROUGH_ACCESS_TEAM_DOMAIN';

/** The application's Access audience (`AUD`) tag. */
export const ACCESS_AUDIENCE_VARIABLE = 'INTERBOROUGH_ACCESS_AUDIENCE';

/** The path of the operator's actor mapping file (`--access-actors`). */
export const ACCESS_ACTORS_VARIABLE = 'INTERBOROUGH_ACCESS_ACTORS';

/** `raw` as an `https` origin with nothing more, or `undefined` for anything else. */
function httpsOrigin(raw: string): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  return parsed.protocol === 'https:' &&
    parsed.pathname === '/' &&
    parsed.search === '' &&
    parsed.hash === '' &&
    parsed.username === '' &&
    parsed.password === ''
    ? new URL(parsed.origin)
    : undefined;
}

/** What hosted mode needs before it may listen. */
export type HostedSettings = {
  /** The HTTPS origin that serves the entire hosted application. */
  readonly publicOrigin: URL;
  /** The team name alone. */
  readonly team: string;
  /** The Cloudflare Access application audience tag required in each assertion. */
  readonly audience: string;
  /** Path to the operator’s file mapping Access identities to workspace actors. */
  readonly actorsPath: string;
};

/**
 * Hosted mode's settings, or `undefined` when it is off, in which case the other four variables
 * are not read. A value of {@link HOSTED_VARIABLE} that is neither on nor off, and any missing or
 * malformed setting of a host that is on, throws.
 */
export function resolveHostedSettings(
  environment: BungalowEnvironment,
): HostedSettings | undefined {
  const mode = environment[HOSTED_VARIABLE];
  if (mode === undefined || mode === '' || mode === '0') return undefined;
  if (mode !== '1') throw new Error(`${HOSTED_VARIABLE} must be 1 or 0.`);
  const required = (variable: string): string => {
    const value = environment[variable];
    if (value === undefined || value === '')
      throw new Error(`Hosted mode needs ${variable} to be set.`);
    return value;
  };
  const publicOrigin = httpsOrigin(required(HOSTED_ORIGIN_VARIABLE));
  if (publicOrigin === undefined) {
    // The value is not echoed: a URL can carry a credential.
    throw new Error(
      `${HOSTED_ORIGIN_VARIABLE} must be an https origin with no path, user name, or password, such as https://agents.example.com.`,
    );
  }
  const audience = required(ACCESS_AUDIENCE_VARIABLE);
  if (/\s/.test(audience)) throw new Error(`${ACCESS_AUDIENCE_VARIABLE} must hold no whitespace.`);
  return {
    publicOrigin,
    team: accessTeamName(required(ACCESS_TEAM_DOMAIN_VARIABLE)),
    audience,
    actorsPath: required(ACCESS_ACTORS_VARIABLE),
  };
}

/**
 * The public origin `INTERBOROUGH_PUBLIC_ORIGIN` names, or `undefined` when it is unset or empty.
 * It must be an `https` origin and nothing more (no path, query, fragment, or user name), because a
 * remote caller sends its key to it: a plain `http` origin would carry the key in the clear, and a
 * path would name an address the host does not serve. Anything else stops the host rather than
 * falling back to loopback in silence, and so does the old name, `INTERBOROUGH_A2A_PUBLIC_ORIGIN`,
 * whatever it holds (its value is not echoed).
 */
export function resolvePublicOrigin(environment: BungalowEnvironment): URL | undefined {
  const renamed = environment[RENAMED_PUBLIC_ORIGIN_VARIABLE];
  if (renamed !== undefined && renamed !== '') {
    throw new Error(
      `${RENAMED_PUBLIC_ORIGIN_VARIABLE} was renamed to ${PUBLIC_ORIGIN_VARIABLE}: set that instead.`,
    );
  }
  const raw = environment[PUBLIC_ORIGIN_VARIABLE];
  if (raw === undefined || raw === '') return undefined;
  const origin = httpsOrigin(raw);
  if (origin === undefined) {
    throw new Error(
      // The value is not echoed: unlike a port, a URL can carry a credential.
      `${PUBLIC_ORIGIN_VARIABLE} must be an https origin with no path, user name, or password, such as https://agents.example.com.`,
    );
  }
  return origin;
}
