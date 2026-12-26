import { expect, test } from 'bun:test';
import { join } from 'node:path';

// The billing README's guide shows `billing-consumer/` file by file, and `test:billing-consumer`
// runs that folder. This holds the two together: what the guide says to write is what runs.
const application = join(import.meta.dir, '../billing-consumer');
const readme = join(import.meta.dir, '../../../packages/billing/README.md');
const HEADING = '## A whole application\n';
// The folder's own README is about the folder, not a file the guide asks for.
const NOT_IN_GUIDE = new Set(['README.md']);
// What a run of the application in its own folder leaves behind.
const GENERATED = /^(?:\.velveteen|\.wrangler|artifact|node_modules|output)\/|^\.dev\.vars$/;

/** Each fenced block of the guide, with the file that the line of prose above it names. */
async function guideBlocks(): Promise<{ file: string; source: string }[]> {
  const markdown = await Bun.file(readme).text();
  const start = markdown.indexOf(HEADING);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + HEADING.length);
  const guide = rest.slice(0, rest.search(/^## /m));
  return [...guide.matchAll(/^(.*)\n\n```.*\n([\s\S]*?)^```$/gm)].map(
    ([, prose = '', source = '']) => ({
      file: /`([^`]+)`/.exec(prose)?.[1] ?? '',
      source,
    }),
  );
}

test('the guide holds every file of the application, whole and once', async () => {
  const blocks = await guideBlocks();
  const files = [...new Bun.Glob('**/*').scanSync({ cwd: application, dot: true })].filter(
    (file) => !GENERATED.test(file) && !NOT_IN_GUIDE.has(file),
  );

  expect(blocks.map((block) => block.file).toSorted()).toEqual(files.toSorted());
  for (const { file, source } of blocks) {
    expect({ file, source }).toEqual({
      file,
      source: await Bun.file(join(application, file)).text(),
    });
  }
});
