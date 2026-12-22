import { existsSync } from 'node:fs';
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

async function needsBatch(root: string, environment: NodeJS.ProcessEnv): Promise<boolean> {
  // A missing catalog may still be a cheap restore. Never probe on prepared launches.
  if (
    environment['TURBO_FORCE'] ||
    existsSync(join(root, 'components/core/.metadata/components.json')) ||
    !existsSync(join(root, 'components/core/scripts/ensure-cinder-generated.ts'))
  )
    return false;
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
      [process.execPath, 'components/core/scripts/ensure-cinder-generated.ts'],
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
