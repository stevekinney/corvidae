import { join } from 'node:path';

/**
 * Every warning the given Svelte compiler raises on the given components, one line each. A consumer
 * that builds with strict warnings, as Velveteen does, cannot use a component that warns (COR-3433).
 * The release verifier runs it on an installed package, and `svelte-compile-warnings.slow.test.ts` on the
 * workspace's sources.
 */
export async function svelteCompileWarnings({
  compiler: { compile, VERSION },
  directory,
  components,
  targets,
}: {
  compiler: typeof import('svelte/compiler');
  directory: string;
  /** Component paths relative to `directory`. */
  components: readonly string[];
  /** `false` analyzes a component without generating code, which raises the same warnings. */
  targets: readonly ('client' | 'server' | false)[];
}): Promise<string[]> {
  const warnings: string[] = [];
  for (const component of components) {
    const filename = join(directory, component);
    const source = await Bun.file(filename).text();
    for (const generate of targets) {
      for (const { code, start } of compile(source, { filename, generate }).warnings) {
        warnings.push(
          `${component}:${start?.line} ${code} (Svelte ${VERSION}, ${generate || 'analysis'})`,
        );
      }
    }
  }
  return warnings;
}
