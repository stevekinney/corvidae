import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import { discoverCinderComponentDirectories } from '@lostgradient/component-tooling/scripts/lib/component-families.ts';

/**
 * Where a component's styles are named. The component's own `.svelte` file imports its stylesheet,
 * so whatever keeps the component keeps its styles. A barrel cannot: Cinder marks every module but
 * the root as free of side effects, so a bundler that sees `import { Button } from
 * '@lostgradient/cinder/button'` goes straight to `button.svelte` and drops the barrel with any
 * stylesheet it imports. A stylesheet cannot name another either: a bundler copies an `@import`
 * into every sheet that writes it.
 */

/** The stylesheets a script imports for their side effect. */
function stylesheetImports(script: string): string[] {
  return ts
    .createSourceFile('script.ts', script, ts.ScriptTarget.Latest, true)
    .statements.flatMap((statement) =>
      ts.isImportDeclaration(statement) &&
      !statement.importClause &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.endsWith('.css')
        ? [statement.moduleSpecifier.text]
        : [],
    );
}

function componentScripts(source: string): string {
  return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1] ?? '')
    .join('\n');
}

const components = discoverCinderComponentDirectories().map(({ directory, name }) => {
  const files = readdirSync(directory);
  const read = (extension: string) =>
    files
      .filter((file) => file.endsWith(extension))
      .map((file) => ({ file, source: readFileSync(join(directory, file), 'utf8') }));
  return { directory, name, files, read };
});

test('a component file imports the component’s own stylesheet', () => {
  const styled = components.filter(({ files, name }) => files.includes(`${name}.css`));
  const missing = styled.filter(
    ({ name, read }) =>
      !read('.svelte').some(({ source }) =>
        stylesheetImports(componentScripts(source)).includes(`./${name}.css`),
      ),
  );
  expect(styled.length).toBeGreaterThan(200);
  expect(missing.map(({ directory }) => directory)).toEqual([]);
});

test('no component module other than a .svelte file imports a stylesheet', () => {
  const offenders = components.flatMap(({ directory, read }) =>
    read('.ts')
      .filter(
        ({ file, source }) => !file.includes('.test.') && stylesheetImports(source).length > 0,
      )
      .map(({ file }) => join(directory, file)),
  );
  expect(offenders).toEqual([]);
});

test('no component stylesheet imports another', () => {
  const offenders = components.flatMap(({ directory, read }) =>
    read('.css')
      .filter(({ source }) => /^\s*@import\b/m.test(source))
      .map(({ file }) => join(directory, file)),
  );
  expect(offenders).toEqual([]);
});

test('comments and strings are not stylesheet imports', () => {
  expect(stylesheetImports("// import './button.css';")).toEqual([]);
  expect(stylesheetImports('const sample = "import \'./button.css\';";')).toEqual([]);
  expect(stylesheetImports('import "./button.css";')).toEqual(['./button.css']);
});
