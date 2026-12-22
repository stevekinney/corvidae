import { existsSync, opendirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { browserChildEnvironment } from '../environment-configuration.ts';

/** The real Playground reads generated manifests from its workspace dependency closure. */
export const PLAYGROUND_METADATA_COMMAND = [
  'bunx',
  '--no-install',
  'turbo',
  'run',
  'metadata',
  '--filter=@lostgradient/playground...',
] as const;

/** Non-executable transit nodes always report a miss. Only real producers count. */
export function coldCatalog(plan: unknown): boolean {
  if (!plan || typeof plan !== 'object' || !('tasks' in plan) || !Array.isArray(plan.tasks))
    return false;
  let core = false;
  for (const task of plan.tasks) {
    if (!task || typeof task.command !== 'string' || !task.command) return false;
    if (task.command === '<NONEXISTENT>') continue;
    if (task.task !== 'metadata' || task.cache?.status !== 'MISS') return false;
    if (task.taskId === '@lostgradient/cinder#metadata') core = true;
  }
  return core;
}

/** Only consider a batch for an empty checkout and cache. Turbo owns any existing entries. */
export function mayNeedColdCatalog(root: string, environment: NodeJS.ProcessEnv): boolean {
  if (
    environment['TURBO_FORCE'] ||
    environment['TURBO_REMOTE_ONLY'] ||
    (environment['TURBO_CACHE'] !== 'local:rw' && environment['TURBO_TOKEN']) ||
    existsSync(join(root, 'components/core/.metadata/components.json')) ||
    !existsSync(join(root, 'components/core/scripts/ensure-cinder-generated.ts'))
  )
    return false;
  const path = resolve(root, environment['TURBO_CACHE_DIR'] || '.turbo/cache');
  try {
    const cache = opendirSync(path);
    try {
      return cache.readSync() === null;
    } finally {
      cache.closeSync();
    }
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }
}

async function needsBatch(root: string, environment: NodeJS.ProcessEnv): Promise<boolean> {
  // A checkout with no local cache can still have remote hits. Confirm every miss.
  if (!mayNeedColdCatalog(root, environment)) return false;
  const dry = Bun.spawn([...PLAYGROUND_METADATA_COMMAND, '--dry=json'], {
    cwd: root,
    env: environment,
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const [output, code] = await Promise.all([new Response(dry.stdout).text(), dry.exited]);
  if (code !== 0) throw new Error(`Playground metadata plan failed (${code}).`);
  try {
    return coldCatalog(JSON.parse(output));
  } catch {
    // An unsupported plan format cannot establish a cold cache. Let Turbo decide.
    return false;
  }
}

/** Batch cold analysis. Turbo still verifies each family and owns cache writes and downstream ordering. */
export async function preparePlaygroundMetadata(
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv = browserChildEnvironment(),
): Promise<void> {
  const batch = await needsBatch(repositoryRoot, environment);
  if (batch) {
    const generator = Bun.spawn(
      [process.execPath, '--no-install', 'components/core/scripts/ensure-cinder-generated.ts'],
      {
        cwd: repositoryRoot,
        env: environment,
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    const code = await generator.exited;
    if (code !== 0) throw new Error(`Cinder catalog preparation failed (${code}).`);
  }
  const child = Bun.spawn([...PLAYGROUND_METADATA_COMMAND], {
    cwd: repositoryRoot,
    env: { ...environment, CINDER_PREPARED_HANDOFF: batch ? '1' : '' },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await child.exited;
  if (code !== 0) throw new Error(`Playground metadata preparation failed (${code}).`);
}

// Called by the playground workspace's prepare:metadata script.
if (import.meta.main) await preparePlaygroundMetadata(resolve(process.cwd(), '../..'));
