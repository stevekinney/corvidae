import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';

const name = process.argv[2];
const packageName = '@lostgradient/' + name;
const require = createRequire(import.meta.url);
const manifestPath = require.resolve(packageName + '/package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  version: string;
  exports: Record<string, string | { default?: string; import?: string }>;
};

for (const [entry, target] of Object.entries(manifest.exports)) {
  const specifier = packageName + entry.slice(1);
  const runtime = typeof target === 'string' ? target : (target.default ?? target.import);
  assert.ok(runtime, specifier);
  if (runtime.endsWith('.js')) {
    await import(specifier);
    continue;
  }
  const resolved = require.resolve(specifier);
  if (runtime.endsWith('.json')) {
    const document: unknown = JSON.parse(readFileSync(resolved, 'utf8'));
    if (!document || typeof document !== 'object' || !('$schema' in document)) continue;
    if (typeof document.$schema !== 'string' || URL.canParse(document.$schema)) continue;
    const schemaPath = resolve(dirname(resolved), document.$schema);
    assert.ok(schemaPath.startsWith(`${dirname(manifestPath)}${sep}`), specifier);
    assert.doesNotThrow(() => JSON.parse(readFileSync(schemaPath, 'utf8')), specifier);
  }
}

if (name === 'markdown') {
  const markdown = await import(packageName);
  const asyncSpecifier = packageName + '/rendering/async';
  const { renderMarkdownAsync } = await import(asyncSpecifier);
  assert.equal(markdown.parse('# Hello').success, true);
  const rendered = await renderMarkdownAsync('# Hello');
  assert.match(rendered.html, /<h1[^>]*>Hello<\/h1>/);
  const renderer = new URL('./render-async.js', import.meta.resolve(asyncSpecifier));
  assert.match(readFileSync(renderer, 'utf8'), /render-worker\.js/);
  assert.ok(readFileSync(new URL('./render-worker.js', renderer)).length > 0);
}
if (name === 'cinder' || name === 'editor') {
  const svelteServer = 'svelte/server';
  const { render } = await import(svelteServer);
  const components = await import(packageName);
  const entry = packageName + (name === 'cinder' ? '/button' : '/markdown-editor');
  const subpath = await import(entry);
  if (name === 'cinder') {
    const { CINDER_BASE } = await import(packageName + '/tokens/runtime');
    assert.equal(CINDER_BASE.packageVersion, manifest.version);
    assert.equal(components.Button, subpath.default);
    assert.match(render(components.Button, { props: {} }).body, /<button/);
    // Divider lives in a family workspace that is not published; the tarball carries its source,
    // component, stylesheet and metadata under Cinder's own subpaths.
    const { default: Divider } = await import(packageName + '/divider');
    assert.equal(components.Divider, Divider);
    assert.match(render(Divider, { props: {} }).body, /cinder-divider/);
    const readJson = (specifier: string): { type?: string; examples?: unknown } =>
      JSON.parse(readFileSync(require.resolve(specifier), 'utf8'));
    assert.equal(readJson(packageName + '/divider/schema').type, 'object');
    assert.ok(Array.isArray(readJson(packageName + '/divider/examples').examples));
    assert.ok(require.resolve(packageName + '/divider/styles').endsWith('divider.css'));
  } else {
    assert.equal(components.MarkdownEditor, subpath.default);
    assert.match(
      render(components.MarkdownEditor, { props: { value: '# Hello' } }).body,
      /textarea|editor/,
    );
  }
}
if (name === 'chat') {
  const { render } = await import('svelte/server');
  const components = await import(packageName);
  const { default: ConversationHeader } = await import(packageName + '/conversation-header');
  const { default: schema } = await import(packageName + '/schema');
  const { default: variables } = await import(packageName + '/variables');
  assert.equal(components.Chat, components.default);
  assert.equal(components.ChatConversationHeader, ConversationHeader);
  assert.equal(schema.type, 'object');
  assert.ok(variables.every((variable: unknown) => typeof variable === 'string'));
  assert.match(
    render(components.default, {
      props: { id: 'npm-release-chat', conversation: components.createConversation() },
    }).body,
    /npm-release-chat-timeline/,
  );
}
if (name === 'cinder-mcp') {
  const child = spawn(join(process.cwd(), 'node_modules/.bin/cinder-mcp'), [], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = createInterface({ input: child.stdout });
  const messages = replies[Symbol.asyncIterator]();
  const send = (payload: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  try {
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'release-check', version: '1.0.0' },
      },
    });
    const initialization = await messages.next();
    assert.equal(initialization.done, false);
    assert.equal(JSON.parse(initialization.value).result.serverInfo.name, 'cinder');
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'resources/read', params: { uri: 'cinder://component/button' } });
    const resource = await messages.next();
    assert.equal(resource.done, false);
    const button = JSON.parse(JSON.parse(resource.value).result.contents[0].text);
    assert.equal(button.component.id, 'button');
    assert.ok(button.schema);
    assert.ok(button.constraints);
  } finally {
    child.stdin.end();
    replies.close();
    child.kill();
  }
}
console.log(`Verified installed ${packageName}`);
