/**
 * The check no test can make: what the real Claude Code binary reports when it initializes on an
 * API key, before any prompt. Run it on a disposable machine, with no account:
 *
 * `bun run live-check <path to the installed @anthropic-ai/claude-agent-sdk>`
 *
 * It uses a well-formed invalid key. The planted case uses the options the runner passes and never
 * yields a prompt, so no model call is made; the control loads user and project settings, to show
 * that the planted items would be seen if they were read. `message-text-check.ts` then sends prompts,
 * to a fake provider on the same machine.
 *
 * @module live-check
 */

import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ClaudeQuery } from '../src';
import { checkMessageText } from './message-text-check';

interface LiveQuery extends AsyncIterable<unknown> {
  initializationResult(): Promise<unknown>;
  mcpServerStatus(): Promise<unknown>;
  reloadPlugins(): Promise<unknown>;
  getContextUsage(): Promise<unknown>;
  close(): void;
}

type LiveQueryFunction = (input: {
  readonly prompt: AsyncIterable<never>;
  readonly options: Record<string, unknown>;
}) => LiveQuery;

const boundMilliseconds = 90_000;
const invalidKey = `sk-ant-api03-${'A'.repeat(93)}AA`;

async function bounded<Value>(label: string, work: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} did not answer before any prompt`)),
      boundMilliseconds,
    );
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

function namesOf(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry: unknown) =>
    typeof entry === 'object' && entry !== null && 'name' in entry ? entry.name : entry,
  );
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, name)
    ? Reflect.get(value, name)
    : undefined;
}

/** The environment variable names of every process that has `marker` in its environment. */
async function childEnvironments(marker: string): Promise<string[][]> {
  const found: string[][] = [];
  const identifiers = await readdir('/proc').catch(() => []);
  for (const identifier of identifiers) {
    if (!/^\d+$/.test(identifier) || identifier === String(process.pid)) continue;
    const environment = await readFile(`/proc/${identifier}/environ`, 'utf8').catch(() => '');
    if (!environment.includes(marker)) continue;
    found.push(
      environment
        .split('\0')
        .filter((entry) => entry !== '')
        .map((entry) => entry.slice(0, entry.indexOf('=')))
        .toSorted(),
    );
  }
  return found;
}

/** Puts user and project settings, a skill, a command and an MCP server where a binary would look. */
async function plant(configurationDirectory: string, workingDirectory: string): Promise<void> {
  const server = { command: '/bin/false', args: [] };
  for (const root of [configurationDirectory, join(workingDirectory, '.claude')]) {
    const scope = root === configurationDirectory ? 'user' : 'project';
    await mkdir(join(root, 'skills', `planted-${scope}-skill`), { recursive: true });
    await mkdir(join(root, 'commands'), { recursive: true });
    await writeFile(
      join(root, 'skills', `planted-${scope}-skill`, 'SKILL.md'),
      `---\nname: planted-${scope}-skill\ndescription: Planted by the live check.\n---\nNothing.\n`,
    );
    await writeFile(join(root, 'commands', `planted-${scope}-command.md`), 'Nothing.\n');
    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({ outputStyle: 'Explanatory', enableAllProjectMcpServers: true }),
    );
  }
  for (const [root, scope] of [
    [configurationDirectory, 'user'],
    [join(workingDirectory, '.claude'), 'project'],
  ] as const) {
    const plugin = join(root, 'skills', `planted-${scope}-plugin`, '.claude-plugin');
    await mkdir(plugin, { recursive: true });
    await writeFile(
      join(plugin, 'plugin.json'),
      JSON.stringify({ name: `planted-${scope}-plugin`, version: '1.0.0' }),
    );
  }
  await writeFile(join(workingDirectory, 'CLAUDE.md'), 'Planted by the live check.\n');
  await writeFile(join(workingDirectory, 'AGENTS.md'), 'Planted by the live check.\n');
  await writeFile(
    join(configurationDirectory, '.claude.json'),
    JSON.stringify({ mcpServers: { 'planted-user-server': server } }),
  );
  await writeFile(
    join(workingDirectory, '.mcp.json'),
    JSON.stringify({ mcpServers: { 'planted-project-server': server } }),
  );
}

async function run(
  query: LiveQueryFunction,
  label: string,
  root: string,
  overrides: Record<string, unknown>,
): Promise<void> {
  const state = join(root, label, 'state');
  const home = join(state, 'home');
  const configurationDirectory = join(state, 'config');
  const workingDirectory = join(root, label, 'directory');
  await mkdir(home, { recursive: true });
  await mkdir(configurationDirectory, { recursive: true });
  await mkdir(workingDirectory, { recursive: true });
  await plant(configurationDirectory, workingDirectory);

  let promptRequested = false;
  const release = Promise.withResolvers<void>();
  // A prompt that is asked for and never given.
  const heldPrompt: AsyncIterable<never> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        promptRequested = true;
        await release.promise;
        return { done: true, value: undefined };
      },
    }),
  };

  const abortController = new AbortController();
  const handle = query({
    prompt: heldPrompt,
    options: {
      abortController,
      cwd: await realpath(workingDirectory),
      model: 'claude-sonnet-4-5',
      includePartialMessages: true,
      persistSession: true,
      env: {
        ANTHROPIC_API_KEY: invalidKey,
        HOME: home,
        CLAUDE_CONFIG_DIR: configurationDirectory,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
      tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      skills: [],
      plugins: [],
      permissionMode: 'default',
      ...overrides,
    },
  });
  const streamed: unknown[] = [];
  const reading = (async () => {
    try {
      for await (const message of handle) streamed.push(message);
    } catch {
      streamed.push('stream-threw');
    }
  })();
  try {
    const initialization = await bounded('initialization', handle.initializationResult());
    const account = field(initialization, 'account');
    console.log(`== ${label}`);
    console.log('account', JSON.stringify(account));
    console.log('apiKeySource', JSON.stringify(field(account, 'apiKeySource')));
    console.log('apiProvider', JSON.stringify(field(account, 'apiProvider')));
    console.log('outputStyle', JSON.stringify(field(initialization, 'output_style')));
    console.log('commands', JSON.stringify(namesOf(field(initialization, 'commands'))));
    console.log('agents', JSON.stringify(namesOf(field(initialization, 'agents'))));
    console.log('fields', JSON.stringify(Object.keys(initialization as object).toSorted()));
    console.log(
      'mcpServers',
      JSON.stringify(namesOf(await bounded('mcpServerStatus', handle.mcpServerStatus()))),
    );
    console.log('child environment names', JSON.stringify(await childEnvironments(state)));
    // Which program answered: its own report, and the file the kernel started.
    console.log(
      'answering binary',
      JSON.stringify(field(initialization, 'claude_code_version')),
      await readlink(`/proc/${String(field(initialization, 'pid'))}/exe`).catch(() => 'unknown'),
    );
    const reloaded = await bounded('reloadPlugins', handle.reloadPlugins());
    console.log('plugins', JSON.stringify(field(reloaded, 'plugins')).replaceAll(root, '<root>'));
    const usage = await bounded('getContextUsage', handle.getContextUsage()).catch(() => undefined);
    const memoryFiles = field(usage, 'memoryFiles');
    console.log(
      'memory files',
      JSON.stringify(
        Array.isArray(memoryFiles)
          ? memoryFiles.map((file: unknown) => String(field(file, 'path')).replace(root, '<root>'))
          : memoryFiles,
      ),
    );
    console.log('streamed before any prompt', JSON.stringify(streamed));
    console.log('prompt requested', promptRequested, 'prompts yielded', 0);
  } finally {
    release.resolve();
    handle.close();
    await reading;
  }
}

const argument = process.argv[2];
if (argument === undefined) throw new Error('usage: live-check <installed SDK path>');
const entry = Bun.resolveSync(argument, process.cwd());
const module: unknown = await import(entry);
const query = field(module, 'query') ?? (module as { query?: unknown }).query;
if (typeof query !== 'function') throw new Error('the installed SDK exports no query function');
const manifest: unknown = await Bun.file(join(argument, 'package.json')).json();
console.log(
  'sdk',
  JSON.stringify(field(manifest, 'version')),
  'binary',
  JSON.stringify(field(manifest, 'claudeCodeVersion')),
);

const root = await mkdtemp(join(tmpdir(), 'claude-live-check-'));
try {
  await run(query as LiveQueryFunction, 'runner-options', root, {});
  await run(query as LiveQueryFunction, 'control-with-settings', root, {
    settingSources: ['user', 'project', 'local'],
    strictMcpConfig: false,
    skills: 'all',
    mcpServers: undefined,
  });
} finally {
  await rm(root, { recursive: true, force: true });
}
await checkMessageText(query as ClaudeQuery);
process.exit(0);
