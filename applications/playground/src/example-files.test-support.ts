import { existsSync } from 'node:fs';

import { COMPONENT_SOURCES, examplePath } from './component-sources.ts';

/** One `*.example.svelte` file, keyed the way the playground names it. */
export type ExampleFile = {
  component: string;
  scenario: string;
  /** `<component>/<scenario>.example.svelte`, whichever package owns the file. */
  relativePath: string;
  /** The absolute path of the file. */
  path: string;
};

/**
 * Every example file in every package the playground documents, read from disk with no
 * discovery cache in between, so a test can compare discovery against the files themselves.
 */
export async function listExampleFiles(): Promise<ExampleFile[]> {
  const files: ExampleFile[] = [];
  for (const source of COMPONENT_SOURCES) {
    for (const root of source.componentRoots()) {
      for await (const relativePath of new Bun.Glob('*/examples/*.example.svelte').scan({
        cwd: root,
      })) {
        const [component, , fileName] = relativePath.split('/');
        const scenario = fileName!.replace(/\.example\.svelte$/u, '');
        files.push({
          component: component!,
          scenario,
          relativePath: `${component}/${fileName}`,
          path: examplePath(source, component!, scenario),
        });
      }
    }
  }
  return files.toSorted((left, right) => left.relativePath.localeCompare(right.relativePath));
}

/** The absolute path of one example, in whichever package owns the component. */
export function exampleFilePath(component: string, scenario: string): string {
  const candidates = COMPONENT_SOURCES.map((source) => examplePath(source, component, scenario));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}
