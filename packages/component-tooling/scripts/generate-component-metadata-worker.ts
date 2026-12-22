/** One sequential component-metadata partition; exits if its parent closes standard input. */
import { existsSync, renameSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { generateSchemaForComponent } from './generate-component-schema.ts';
import { generateVariablesForComponent } from './generate-component-variables.ts';
import { componentPackage } from './lib/component-package.ts';
import { analyzeSharedComponent } from './lib/shared-component-analysis.ts';

function componentOwner(directory: string): string {
  let current = resolve(directory);
  while (!existsSync(join(current, 'package.json'))) {
    const parent = dirname(current);
    if (parent === current) throw new Error(`No package owns ${directory}`);
    current = parent;
  }
  return current;
}

if (import.meta.main) {
  const components = z
    .array(z.object({ directory: z.string(), name: z.string() }))
    .parse(JSON.parse(process.argv[2] ?? ''));
  void (async () => {
    const reader = Bun.stdin.stream().getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) continue;
    process.exit(1);
  })();
  const results = [];
  for (const { directory, name } of components) {
    const filePath = join(directory, `${name}.svelte`);
    let schema;
    let facts = null;
    if (existsSync(filePath)) {
      const owner = componentOwner(directory);
      const repository = resolve(import.meta.dir, '../../..');
      const relativeOwner = relative(repository, owner);
      const repositoryRoot =
        relativeOwner === '..' || relativeOwner.startsWith(`..${sep}`) ? owner : repository;
      const analysis = await analyzeSharedComponent({
        filePath,
        repositoryRoot,
        importPath: componentPackage(owner).publicImport,
      });
      schema = analysis.schema;
      facts = {
        ...analysis.facts,
        playground: analysis.playground,
        unsupportedProps: schema.metadata?.unsupportedProps ?? [],
      };
    } else {
      schema = generateSchemaForComponent({
        typesFilePath: join(directory, `${name}.types.ts`),
        componentName: name,
      }).schema;
    }
    const variables = await generateVariablesForComponent({
      componentDirectory: directory,
      componentName: name,
    });
    results.push({ name, schema, variables: variables.variables, facts });
  }
  // Write beside the destination, then rename, so the parent never reads a partial file.
  const resultPath = z.string().min(1).parse(process.argv[3]);
  await Bun.write(`${resultPath}.partial`, JSON.stringify(results));
  renameSync(`${resultPath}.partial`, resultPath);
  process.exit(0);
}
