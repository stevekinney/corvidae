import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import ts from 'typescript';

/** Every bare specifier reachable from `entry` through relative imports, type-only ones too. */
async function specifiersFrom(entry: string): Promise<Set<string>> {
  const bare = new Set<string>();
  const seen = new Set<string>();
  const pending = [resolve(import.meta.dir, entry)];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const { importedFiles } = ts.preProcessFile(await Bun.file(file).text(), true, true);
    for (const { fileName } of importedFiles) {
      if (fileName.startsWith('.')) pending.push(resolve(file, '..', fileName));
      else bare.add(fileName);
    }
  }
  return bare;
}

const weft = (specifiers: Set<string>) =>
  [...specifiers].filter((each) => each.startsWith('@lostgradient/weft'));

describe('AC15', () => {
  test('the package entry reaches no Weft import', async () => {
    const specifiers = await specifiersFrom('./index.ts');
    expect(specifiers).toContain('zod');
    expect(weft(specifiers)).toEqual([]);
  });

  test('the same walk finds Weft behind ./weft', async () => {
    expect(weft(await specifiersFrom('./weft-worker.ts'))).not.toEqual([]);
  });
});
