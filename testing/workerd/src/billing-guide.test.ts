import { expect, test } from 'bun:test';
import { join } from 'node:path';

// The billing README's guide shows `billing-consumer/` file by file, and `test:billing-consumer`
// runs that folder. This holds the two together: what the guide says to write is what runs, and
// what it says to type is there.
const application = join(import.meta.dir, '../billing-consumer');
const readme = await Bun.file(join(import.meta.dir, '../../../packages/billing/README.md')).text();
const GUIDE = 'A whole application';
const RUNNING = 'Running and deploying it';

// The folder's files, without what `.gitignore` names, which a run of the folder leaves behind.
const gitignore = await Bun.file(join(application, '.gitignore')).text();
const ignored = gitignore.split('\n').filter(Boolean);
const sources = new Map<string, string>();
for (const file of new Bun.Glob('**/*').scanSync({ cwd: application, dot: true })) {
  // A name ending in a slash is a directory.
  const left = ignored.some((name) => (name.endsWith('/') ? file.startsWith(name) : file === name));
  // Also not asked for: the folder's own README, which is about the folder, and the lockfile,
  // which an application keeps and a guide does not write.
  if (left || file === 'README.md' || file === 'bun.lock') continue;
  sources.set(file, await Bun.file(join(application, file)).text());
}

const manifest: { scripts: Record<string, string> } = JSON.parse(
  sources.get('package.json') ?? '{}',
);

/** Where the guide and the folder differ. */
function differences(markdown: string): string[] {
  let section = '';
  let prose = '';
  const blocks: { file: string; source: string }[] = [];
  const commands: string[] = [];
  // Parsed as Markdown, so that every code block is seen, however it is written.
  Bun.markdown.render(markdown, {
    heading: (text, { level }) => {
      if (level <= 2) section = text;
      return '';
    },
    paragraph: (text) => {
      prose = text;
      return '';
    },
    codespan: (text) => {
      // A command can also be named in a sentence.
      if (section === RUNNING && text.startsWith('bun run ')) commands.push(text);
      return `\`${text}\``;
    },
    code: (source) => {
      // A block's file is the one named in the paragraph above it.
      if (section === GUIDE) blocks.push({ file: /`([^`]+)`/.exec(prose)?.[1] ?? '', source });
      if (section === RUNNING) commands.push(source);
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
  for (const command of commands) {
    for (const [, script = ''] of command.matchAll(/\bbun run ([\w:-]+)/g)) {
      if (!Object.hasOwn(manifest.scripts, script)) found.push(`there is no script "${script}"`);
    }
    for (const [file] of command.matchAll(/(?<![\w./-])[\w+./-]+\.(?:tsx?|jsonc?|svelte)\b/g)) {
      if (!sources.has(file)) found.push(`there is no file "${file}"`);
    }
  }
  return found;
}

test('the guide holds every file of the application, whole and once', () => {
  expect(sources.size).toBeGreaterThan(0);
  expect(differences(readme)).toEqual([]);
});

test.each([
  ['with no blank line above it', '`format.ts` says more.\n```typescript\nwrong\n```\n'],
  ['fenced with tildes', '`format.ts` says more.\n\n~~~typescript\nwrong\n~~~\n'],
  ['indented', '`format.ts` says more.\n\n    wrong\n'],
])('a wrong block %s is seen', (_how, block) => {
  const heading = `## ${GUIDE}\n`;
  const changed = readme.replace(heading, `${heading}\n${block}\n`);
  expect(differences(changed)).toEqual([
    'a block under "format.ts" matches no file',
    'format.ts is in the guide 2 times',
  ]);
});

test.each([
  ['a script', '```sh\nbun run publish\n```', 'there is no script "publish"'],
  ['a script in a sentence', 'Run `bun run serve`.', 'there is no script "serve"'],
  [
    'a file',
    '```sh\nbunx --bun billing push --catalog prices.ts\n```',
    'there is no file "prices.ts"',
  ],
])('a command that names %s that is not there is seen', (_what, command, difference) => {
  const heading = `## ${RUNNING}\n`;
  const changed = readme.replace(heading, `${heading}\n${command}\n`);
  expect(differences(changed)).toEqual([difference]);
});
