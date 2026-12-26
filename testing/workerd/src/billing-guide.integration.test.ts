import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { expect, test } from 'bun:test';
import { join } from 'node:path';

// The billing README's guide shows `billing-consumer/` file by file, and `test:billing-consumer`
// runs that folder. This holds the two together: what the guide says to write is what runs.
const application = join(import.meta.dir, '../billing-consumer');
const readme = await Bun.file(join(import.meta.dir, '../../../packages/billing/README.md')).text();
const HEADING = 'A whole application';

// What Git tracks, so that what a run of the folder leaves behind is not asked for.
const listing = await runWithHangGuard(['git', 'ls-files', '-z'], { cwd: application });
const sources = new Map<string, string>();
for (const file of listing.stdout.toString().split('\0')) {
  // The folder's own README is about the folder, not a file the guide asks for.
  if (file === '' || file === 'README.md') continue;
  sources.set(file, await Bun.file(join(application, file)).text());
}

/** Where the guide and the folder differ. */
function differences(markdown: string): string[] {
  let inGuide = false;
  let prose = '';
  const blocks: { file: string; source: string }[] = [];
  // Parsed as Markdown, so that every code block is seen, however it is written.
  Bun.markdown.render(markdown, {
    heading: (text, { level }) => {
      if (level <= 2) inGuide = text === HEADING;
      return '';
    },
    paragraph: (text) => {
      prose = text;
      return '';
    },
    codespan: (text) => `\`${text}\``,
    code: (source) => {
      // A block's file is the one named in the paragraph above it.
      if (inGuide) blocks.push({ file: /`([^`]+)`/.exec(prose)?.[1] ?? '', source });
      return '';
    },
  });
  const found: string[] = [];
  for (const { file, source } of blocks) {
    if (sources.get(file) !== source) found.push(`a block under "${file}" matches no file`);
  }
  for (const file of sources.keys()) {
    const times = blocks.filter((block) => block.file === file).length;
    if (times !== 1) found.push(`${file} is in the guide ${times} times`);
  }
  return found;
}

test('the guide holds every file of the application, whole and once', () => {
  expect(listing.exitCode).toBe(0);
  expect(sources.size).toBeGreaterThan(0);
  expect(differences(readme)).toEqual([]);
});

test.each([
  ['with no blank line above it', '`format.ts` says more.\n```typescript\nwrong\n```\n'],
  ['fenced with tildes', '`format.ts` says more.\n\n~~~typescript\nwrong\n~~~\n'],
  ['indented', '`format.ts` says more.\n\n    wrong\n'],
])('a wrong block %s is seen', (_how, block) => {
  const heading = `## ${HEADING}\n`;
  const changed = readme.replace(heading, `${heading}\n${block}\n`);
  expect(differences(changed)).toEqual([
    'a block under "format.ts" matches no file',
    'format.ts is in the guide 2 times',
  ]);
});
