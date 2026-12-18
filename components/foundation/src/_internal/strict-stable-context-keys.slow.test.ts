import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import ts from 'typescript';

import { cinderSourceDirectories } from '../styles/cinder-source.test-support.ts';

// Cinder's context providers are spread over this workspace and Cinder's own `src`.
const sourceRoots = [join(import.meta.dir, '..'), ...cinderSourceDirectories()];

async function* sourcePaths(): AsyncGenerator<{ path: string; root: string }> {
  for (const root of sourceRoots) {
    for await (const path of new Bun.Glob('**/*.ts').scan({ cwd: root, absolute: true })) {
      yield { path, root };
    }
  }
}

describe('stable component context keys', () => {
  test('each provider family has a distinct global key', async () => {
    const uses: Array<{ key: string; path: string }> = [];
    for await (const { path, root } of sourcePaths()) {
      const text = await readFile(path, 'utf8');
      // The AST walk below can only match an identifier spelled `strictStableContext`, so a file
      // whose text lacks that substring cannot contain a call it would match. Parsing the rest of
      // the tree (over a thousand files) is what pushed this test past its budget under load.
      if (!text.includes('strictStableContext')) continue;
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node): void {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'strictStableContext'
        ) {
          const key = node.arguments[0];
          expect(key !== undefined && ts.isStringLiteral(key)).toBe(true);
          if (key && ts.isStringLiteral(key)) {
            uses.push({ key: key.text, path: relative(root, path) });
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }

    expect(uses.length).toBeGreaterThan(1);
    const duplicates = uses.filter(
      (use, index) => uses.findIndex((other) => other.key === use.key) !== index,
    );
    expect(duplicates).toEqual([]);
  });
});
