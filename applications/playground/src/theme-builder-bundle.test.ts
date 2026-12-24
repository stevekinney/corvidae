import { expect, it } from 'bun:test';

import { handleRequest, PORT } from './playground-server.ts';

const origin = `http://localhost:${PORT}`;
const load = async (path: string) => {
  const response = await handleRequest(new Request(new URL(path, origin)));
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.text();
};
const landing = await load('/');
const builder = await load('/theme-builder');
const registryUrl = /data-velveteen-start>import \{start\} from "([^"]+)"/.exec(landing)?.[1];
if (registryUrl === undefined) throw new Error('Missing the browser registry');
const registry = await load(registryUrl);

it('keeps the workbench and worker out of the shared browser entry', () => {
  expect(builder).toContain('Theme builder');
  expect(landing).toContain('href="/theme-builder"');
  expect(landing).not.toContain('theme-runtime-worker.js');
  expect(registry).not.toContain('theme-runtime-worker.js');
  expect(registry).not.toContain('cinder-theme-preview');
});
