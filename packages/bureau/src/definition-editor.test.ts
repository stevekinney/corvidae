/**
 * COR-3421 — the stored forms: each one's golden vector, and every value that must read unknown.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';

import { createAgentIdRenameStore } from './agent-id-rename-store.ts';
import {
  canonicalJson,
  createDefinitionEditorStore,
  definitionDigest,
  definitionEditorKey,
  editorOfActor,
} from './definition-editor.ts';

const DIGEST = '0'.repeat(64);

function openEditors() {
  const kv = textValueStore(new MemoryStorage());
  return { kv, store: createDefinitionEditorStore(kv, () => {}) };
}

describe('the editor record', () => {
  it('has these stored forms', async () => {
    const { kv, store } = openEditors();
    expect(definitionEditorKey('hook', 'a:b/c')).toBe('bureau-definition-editor:v1:hook:a%3Ab%2Fc');
    expect(definitionEditorKey('agent', 'writer', 3)).toBe(
      'bureau-definition-editor:v1:agent:writer:3',
    );
    await store.record('person', DIGEST, { by: 'person', principal: 'api-key:alice' });
    expect(await kv.get('person')).toBe(
      `{"version":1,"digest":"${DIGEST}","editor":{"by":"person","principal":"api-key:alice"}}`,
    );
    await store.record('run', DIGEST, { by: 'agent-run', runId: 'run-1' });
    expect(await kv.get('run')).toBe(
      `{"version":1,"digest":"${DIGEST}","editor":{"by":"agent-run","runId":"run-1"}}`,
    );
  });

  it('digests the same content the same way whatever its key order', () => {
    expect(canonicalJson({ b: [1, undefined], a: { d: 1, c: undefined } })).toBe(
      '{"a":{"d":1},"b":[1,null]}',
    );
    expect(definitionDigest({ a: 1, b: 2 })).toBe(definitionDigest({ b: 2, a: 1 }));
    expect(definitionDigest({ a: 1 })).toBe(
      '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862',
    );
  });

  const valid = { version: 1, digest: DIGEST, editor: { by: 'person', principal: 'api-key:a' } };

  it.each([
    ['truncated text', JSON.stringify(valid).slice(0, 30)],
    ['not an object', '"api-key:a"'],
    ['an array', '[1]'],
    ['a newer version', JSON.stringify({ ...valid, version: 2 })],
    ['no version', JSON.stringify({ ...valid, version: undefined })],
    ['no digest', JSON.stringify({ ...valid, digest: undefined })],
    ['a digest that is not text', JSON.stringify({ ...valid, digest: 1 })],
    ['an unknown kind of editor', JSON.stringify({ ...valid, editor: { by: 'deployment' } })],
    ['a person with no name', JSON.stringify({ ...valid, editor: { by: 'person' } })],
    ['an empty name', JSON.stringify({ ...valid, editor: { by: 'person', principal: '' } })],
    ['a run with no id', JSON.stringify({ ...valid, editor: { by: 'agent-run', runId: 1 } })],
    ['no editor', `{"version":1,"digest":"${DIGEST}"}`],
  ])('reads %s as no record', async (_name, text) => {
    const { kv, store } = openEditors();
    await kv.set('k', text);
    expect(await store.read('k')).toBeUndefined();
  });

  it('answers only for the content it names', async () => {
    const { kv, store } = openEditors();
    expect(await store.read('k')).toBeUndefined();
    await store.record('k', DIGEST, { by: 'agent-run', runId: 'run-1' });
    expect(await store.read('k', DIGEST)).toEqual({ by: 'agent-run', runId: 'run-1' });
    expect(await store.read('k', 'other')).toBeUndefined();
    await store.record('k', DIGEST, undefined);
    expect(await kv.get('k')).toBeNull();
  });

  it('reports a record it cannot write and does not fail the write before it', async () => {
    const kv = textValueStore(new MemoryStorage());
    const reported: string[] = [];
    const store = createDefinitionEditorStore(
      { ...kv, set: () => Promise.reject(new Error('full')) },
      (message) => reported.push(message),
    );
    await store.record('k', DIGEST, { by: 'person', principal: 'api-key:a' });
    expect(reported).toHaveLength(1);
  });

  it('names nobody for an actor that is nobody in particular', () => {
    for (const actor of [undefined, '', 'anonymous:local', 'system:scheduler', 'agent-run:']) {
      expect([actor, editorOfActor(actor)]).toEqual([actor, undefined]);
    }
    expect(editorOfActor('api-key:a')).toEqual({ by: 'person', principal: 'api-key:a' });
    expect(editorOfActor('agent-run:r')).toEqual({ by: 'agent-run', runId: 'r' });
  });
});

describe('the rename record', () => {
  const request = { from: 'a', to: 'b', sourceHash: DIGEST };
  const base = `"from":"a","to":"b","sourceHash":"${DIGEST}","phase":"prepared"`;
  const open = () => {
    const kv = textValueStore(new MemoryStorage());
    return { kv, store: createAgentIdRenameStore(kv) };
  };
  const key = 'bureau-agent-id-rename:v1:a';

  it('adds the renamer after the fields it had', async () => {
    const { kv, store } = open();
    await store.reserve({ ...request, renamer: 'api-key:alice' });
    expect(await kv.get(key)).toBe(`{${base},"renamer":"api-key:alice"}`);
  });

  it.each([
    ['written before renamers', `{${base}}`],
    ['with a renamer that is not text', `{${base},"renamer":{"v":2}}`],
  ])('reads and advances one %s', async (_name, text) => {
    const { kv, store } = open();
    await kv.set(key, text);
    await kv.set('bureau-agent-id-rename:v1:b', text);
    const record = await store.get('a');
    expect(record).toBeDefined();
    await store.advance(record!, 'target-validated');
    expect(await kv.get(key)).toBe(text.replace('prepared', 'target-validated'));
  });
});
