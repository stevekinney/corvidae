/** The real Playground reads generated manifests from its workspace dependency closure. */
export const PLAYGROUND_METADATA_COMMAND = [
  'bunx',
  '--no-install',
  'turbo',
  'run',
  'metadata',
  '--filter=@lostgradient/playground...',
] as const;

/** Prepare the same cached metadata tasks before starting a live Playground. */
export async function preparePlaygroundMetadata(
  repositoryRoot: string,
  environment = process.env,
): Promise<void> {
  const child = Bun.spawn([...PLAYGROUND_METADATA_COMMAND], {
    cwd: repositoryRoot,
    env: environment,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await child.exited;
  if (code !== 0) throw new Error(`Playground metadata preparation failed (${code}).`);
}
