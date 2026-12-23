/**
 * How a published package names another package of ours (owner decisions, 2026-12-22). Outside a
 * lockstep family it names a range, never one exact version: beside any other version, npm and Bun
 * silently install a second copy, whose errors, contexts and symbols the first does not share.
 */

/** Each core whose `<core>-*` companions release with it, all at one version. */
const lockstepCores = ['@lostgradient/backchannel', '@lostgradient/operative'];

function lockstepCoreOf(packageName: string): string | undefined {
  return lockstepCores.find((core) => packageName === core || packageName.startsWith(`${core}-`));
}

/** Whether we publish this package. Two of ours keep unscoped names. */
export function isInternalPackage(name: string): boolean {
  return name.startsWith('@lostgradient/') || name === 'armorer' || name === 'conversationalist';
}

/**
 * That version and every later one below the next major. A caret would not do: below 1.0 it stops
 * at the next minor, so each minor would need a release of every package that names it.
 */
export function openReleaseRange(version: string): string {
  return `>=${version} <${Number.parseInt(version, 10) + 1}.0.0`;
}

/**
 * The range a release publishes for one of our packages, and whether it must be a peer. Packages of
 * one lockstep family name each other as exact peers, so npm refuses a mixed install instead of
 * nesting a second copy, and a release at another version than its family's is an error.
 */
export function publishedInternalDependency(options: {
  packageName: string;
  version: string;
  dependency: string;
  dependencyVersion: string;
}): { range: string; peer: boolean } {
  const { packageName, version, dependency, dependencyVersion } = options;
  const core = lockstepCoreOf(packageName);
  if (core === undefined || core !== lockstepCoreOf(dependency)) {
    return { range: openReleaseRange(dependencyVersion), peer: false };
  }
  if (dependencyVersion !== version) {
    throw new Error(
      `${packageName} ${version} releases in lockstep with ${dependency}, so it cannot name ${dependencyVersion}`,
    );
  }
  return { range: version, peer: true };
}

/**
 * The installs that pin a clean consumer to the oldest version of each package of ours a tarball
 * accepts, which is the one it was built against. Left alone, npm picks the newest. A package the
 * caller supplies as a tarball is already pinned, and an optional peer is the consumer's choice.
 */
export function oldestAcceptedInstalls(
  manifest: {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  },
  suppliedTarballs: readonly string[],
): string[] {
  const ranges = Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies });
  return ranges.flatMap(([name, range]) => {
    const oldest = /^>=(\S+)/.exec(range)?.[1];
    if (oldest === undefined || !isInternalPackage(name)) return [];
    if (manifest.peerDependenciesMeta?.[name]?.optional === true) return [];
    const archivePrefix = `${name.replace('@', '').replace('/', '-')}-`;
    const supplied = suppliedTarballs.some((file) => {
      const archive = file.slice(file.lastIndexOf('/') + 1);
      return archive.startsWith(archivePrefix) && /^\d/.test(archive.slice(archivePrefix.length));
    });
    return supplied ? [] : [`${name}@${oldest}`];
  });
}
