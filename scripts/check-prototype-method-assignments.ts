/**
 * Reject a test that assigns a method onto a DOM prototype.
 *
 * A test that stubs `HTMLElement.prototype.getBoundingClientRect = stub` and later restores it with
 * `HTMLElement.prototype.getBoundingClientRect = original` leaves an own property where the method
 * was inherited from `Element.prototype`. Every later test file in the same `bun test` process that
 * stubs `Element.prototype.getBoundingClientRect` then measures nothing through `HTMLElement`
 * instances: Table's container test waited out the 120-second hang guard whenever it ran after
 * DockedActionBar's (fixed in 860e13a569). `stubPrototypeMethod(prototype, name, stub)` from
 * `@lostgradient/testing` restores the prototype's own descriptor exactly, or deletes the property
 * when there was none.
 *
 * The guard flags each code line (not a `//` or `*` comment line) of a `bun test` file
 * (`*.test.ts`) that assigns to `<DOM constructor>.prototype.<name>`, where the constructor is
 * `Element`, `Node`, `Document`, or an `HTML*Element` or `SVG*Element` interface, optionally
 * reached through `window.` or `globalThis.`. Playwright specs are out of scope: their stubs run in
 * a browser page that no later file shares. It does not read `Object.defineProperty`, which keeps
 * the descriptor in the author's hands. Runs from `lint:guards`.
 */

import { join } from 'node:path';

const root = join(import.meta.dir, '..');

const TEST_FILE = /\.test\.ts$/u;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/u;
const DOM_PROTOTYPE_ASSIGNMENT =
  /(?<![\w.$])(?:(?:window|globalThis)\.)?(?:Element|Node|Document|HTML\w*Element|SVG\w*Element)\.prototype\.[\w$]+\s*=(?![=>])/u;

/** The 1-based lines of `source` that assign a method onto a DOM prototype. */
export function domPrototypeAssignments(source: string): number[] {
  const found: number[] = [];
  source.split('\n').forEach((line, index) => {
    if (!COMMENT_LINE.test(line) && DOM_PROTOTYPE_ASSIGNMENT.test(line)) found.push(index + 1);
  });
  return found;
}

function scannedFiles(): string[] {
  const listed = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
  });
  if (listed.exitCode !== 0) throw new Error('git ls-files failed');
  return listed.stdout
    .toString()
    .split('\n')
    .filter((file) => TEST_FILE.test(file));
}

async function main(): Promise<void> {
  let failures = 0;
  const files = scannedFiles();
  for (const file of files) {
    const handle = Bun.file(join(root, file));
    if (!(await handle.exists())) continue;
    for (const line of domPrototypeAssignments(await handle.text())) {
      failures += 1;
      process.stderr.write(
        `check-prototype-method-assignments — ${file}:${line}: assigning a DOM prototype method leaves an own property that shadows a later file's stub on an ancestor prototype. Use \`stubPrototypeMethod(prototype, name, stub)\` from \`@lostgradient/testing\` and call the restore it returns.\n`,
      );
    }
  }
  if (failures > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`check-prototype-method-assignments — OK (${files.length} test files).\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-prototype-method-assignments failed:', error);
    process.exitCode = 1;
  });
}
