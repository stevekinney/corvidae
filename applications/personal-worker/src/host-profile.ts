/**
 * Whether this process may hold a model account at all: one person's machine, refused by default. No
 * flag or setting turns a refusal off. A remote virtual machine with none of these signs reads as
 * that person's machine, which is the limit Interborough records for its own home.
 */
import { lstatSync } from 'node:fs';

import { errorCode } from './failure.ts';

/** Files a container runtime leaves in every container it starts. */
const containerMarkers = ['/.dockerenv', '/run/.containerenv'] as const;

export type HostProbes = {
  readonly platform: string;
  /** The variables that name a container: `container` and `KUBERNETES_SERVICE_HOST`. */
  readonly environment: {
    readonly container?: string | undefined;
    readonly KUBERNETES_SERVICE_HOST?: string | undefined;
  };
  /** Throws `ENOENT` when nothing is at `path`, as `lstat` does. */
  readonly inspect: (path: string) => void;
};

export type HostProfile = 'personal-machine' | 'unsupported-platform' | 'container' | 'unknown';

export function inspectPath(path: string): void {
  lstatSync(path);
}

export function detectHostProfile(probes: HostProbes): HostProfile {
  if (probes.platform !== 'darwin' && probes.platform !== 'linux') return 'unsupported-platform';
  const { container, KUBERNETES_SERVICE_HOST } = probes.environment;
  if (container !== undefined || KUBERNETES_SERVICE_HOST !== undefined) return 'container';
  for (const marker of containerMarkers) {
    try {
      probes.inspect(marker);
      return 'container';
    } catch (error) {
      // Only "not there" says it is not a container; anything else says nothing.
      if (errorCode(error) !== 'ENOENT') return 'unknown';
    }
  }
  return 'personal-machine';
}
