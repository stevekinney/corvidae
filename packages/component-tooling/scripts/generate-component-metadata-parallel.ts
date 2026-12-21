/** Isolated schema generators for a component package's metadata task. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { DiscoveredComponent } from './lib/component-meta.ts';

const resultSchema = z.object({
  name: z.string(),
  schema: z.record(z.string(), z.unknown()),
  variables: z.array(z.string()),
  facts: z
    .object({
      bindings: z.array(
        z.object({
          name: z.string(),
          localName: z.string().optional(),
          bindable: z.boolean(),
          defaultProvenance: z.enum([
            'absent',
            'static',
            'raw-expression',
            'contextual',
            'bindable-empty',
          ]),
          defaultValue: z.unknown().optional(),
          defaultExpression: z.string().optional(),
        }),
      ),
      dependencies: z.array(
        z
          .string()
          .refine(
            (path) =>
              path.length > 0 &&
              !isAbsolute(path) &&
              !path.split('/').includes('..') &&
              !path.includes('\\'),
          ),
      ),
      rawPlayground: z.record(z.string(), z.unknown()),
      playground: z.record(z.string(), z.unknown()),
      unsupportedProps: z.array(z.record(z.string(), z.unknown())),
    })
    .nullable(),
});
export type ComponentMetadataResult = z.infer<typeof resultSchema>;

/** Divide the already-sorted components evenly without changing their order within a batch. */
export function partitionComponents<T>(components: readonly T[]): T[][] {
  const batches: [T[], T[]] = [[], []];
  components.forEach((component, index) => batches[index % 2]!.push(component));
  return batches.filter((batch) => batch.length > 0);
}

/** Refuse incomplete, duplicate or unexpected results, then restore discovery order. */
export function orderMetadataResults(
  expected: readonly string[],
  results: readonly ComponentMetadataResult[],
): ComponentMetadataResult[] {
  const byName = new Map(results.map((result) => [result.name, result]));
  if (
    byName.size !== results.length ||
    byName.size !== expected.length ||
    new Set(expected).size !== expected.length ||
    expected.some((name) => !byName.has(name))
  ) {
    throw new Error('Metadata workers returned an incomplete or duplicate component set');
  }
  return expected.map((name) => byName.get(name)!);
}

/** Parse one worker's result file; a malformed file names the worker, its size and its tail. */
export async function readWorkerResult(
  path: string,
  index: number,
): Promise<ComponentMetadataResult[]> {
  const text = await Bun.file(path).text();
  try {
    return z.array(resultSchema).parse(JSON.parse(text));
  } catch (error) {
    throw new Error(
      `Component metadata worker ${index} wrote an unreadable result (${Buffer.byteLength(text)} bytes, ending ${JSON.stringify(text.slice(-200))}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** Run owned workers to settlement, cancelling their siblings on failure or interruption. */
export async function generateComponentMetadataInWorkers(
  components: readonly DiscoveredComponent[],
): Promise<ComponentMetadataResult[]> {
  const batches = partitionComponents(components);
  if (batches.length === 0) return [];
  const children: Array<ReturnType<typeof Bun.spawn<'pipe', 'ignore', 'inherit'>>> = [];
  const resultDirectory = mkdtempSync(join(tmpdir(), 'component-metadata-'));
  let interrupted = false;
  const stopErrors: unknown[] = [];
  const stopChild = (child: (typeof children)[number]) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill('SIGTERM');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
        stopErrors.push(error);
    }
  };
  const stop = () => {
    if (interrupted) return;
    interrupted = true;
    for (const child of children) stopChild(child);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    // Results travel through a file, never a pipe: a large payload on a piped stdout was lost
    // or corrupted in CI under load (COR-2088).
    const resultPaths = batches.map((_, index) => join(resultDirectory, `worker-${index}.json`));
    for (const [index, batch] of batches.entries()) {
      children.push(
        Bun.spawn(
          [
            process.execPath,
            '--no-install',
            join(import.meta.dir, 'generate-component-metadata-worker.ts'),
            JSON.stringify(batch),
            resultPaths[index]!,
          ],
          {
            stdin: 'pipe',
            stdout: 'ignore',
            stderr: 'inherit',
          },
        ),
      );
    }
    const results = await Promise.all(
      children.map(async (child, index) => {
        const code = await child.exited;
        if (code !== 0) throw new Error(`Component metadata worker exited ${code}`);
        return readWorkerResult(resultPaths[index]!, index);
      }),
    );
    if (interrupted) throw new Error('Component metadata generation was interrupted');
    return orderMetadataResults(
      components.map(({ name }) => name),
      results.flat(),
    );
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    for (const child of children) {
      stopChild(child);
      try {
        void child.stdin.end();
      } catch {
        /* A completed worker has already closed its pipe. */
      }
    }
    await Promise.all(children.map((child) => child.exited));
    rmSync(resultDirectory, { recursive: true, force: true });
    await reportStopErrors(stopErrors);
  }
}

async function reportStopErrors(errors: readonly unknown[]): Promise<void> {
  if (errors.length > 0) throw new AggregateError(errors, 'Could not stop every metadata worker');
}
