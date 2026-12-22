/**
 * The stored formats, pinned. These bytes exist in people's homes, so a change to them is a new
 * version, never an edit of version 1.
 */
import { describe, expect, test } from 'bun:test';

import {
  parseApiKeyRecord,
  parseConnectionsState,
  parseSealingKeyRecord,
} from './connection-records.ts';

const STATE =
  '{"version":1,"revision":3,"connections":[{"provider":"chatgpt","account":"subject","revision":2},{"provider":"openai","account":"digest","revision":3}],"clients":["client"],"summary":{"policy":"digest"},"unsettled":["renewal","sign-in","dropped"],"rejected":[{"provider":"openai","generation":"generation"}]}';
const API_KEY_RECORD = '{"version":1,"apiKey":"sk-synthetic"}';
const REMOVED_API_KEY_RECORD = '{"version":1,"apiKey":null}';
const SEALING_KEY = '{"version":1,"key":"synthetic"}';

const state = () => JSON.parse(STATE) as Record<string, unknown>;

describe('the version 1 records', () => {
  test('are read, and written back, as the same bytes', () => {
    expect(JSON.stringify(parseConnectionsState(state()))).toBe(STATE);
    for (const text of [API_KEY_RECORD, REMOVED_API_KEY_RECORD])
      expect(JSON.stringify(parseApiKeyRecord(JSON.parse(text)))).toBe(text);
    expect(JSON.stringify(parseSealingKeyRecord(SEALING_KEY))).toBe(SEALING_KEY);
  });

  test('of a newer version are refused as newer', () => {
    const newer = 'was written by a newer version of corvidae-worker. It was left as it is.';
    expect(() => parseConnectionsState({ ...state(), version: 2 })).toThrow(newer);
    expect(() => parseApiKeyRecord({ version: 2 })).toThrow(newer);
    expect(() => parseSealingKeyRecord('{"version":2,"key":"k"}')).toThrow(newer);
  });

  test.each([
    ['nothing', null],
    ['a list', []],
    ['an extra field', { ...state(), extra: true }],
    ['a missing field', { version: 1, revision: 0, connections: [], clients: [] }],
    ['an inherited version', Object.create(state()) as unknown],
    ['an unknown provider', { ...state(), connections: [entry({ provider: 'constructor' })] }],
    ['a revision never used', { ...state(), connections: [entry({ revision: 4 })] }],
    ['one provider twice', { ...state(), connections: [entry({}), entry({})] }],
    ['an empty client', { ...state(), clients: [''] }],
    ['consent without a policy', { ...state(), summary: {} }],
    ['an unsettled cause it does not know', { ...state(), unsettled: ['other'] }],
    ['an unsettled cause named twice', { ...state(), unsettled: ['renewal', 'renewal'] }],
    ['a rejection without a generation', { ...state(), rejected: [{ provider: 'openai' }] }],
    [
      'a rejection of an unknown provider',
      { ...state(), rejected: [{ provider: 'toString', generation: 'g' }] },
    ],
  ])('refuse %s', (_name, value) => {
    expect(() => parseConnectionsState(value)).toThrow('is not valid. It was left as it is.');
  });

  test('never quote a sealing key that cannot be read', () => {
    expect(() => parseSealingKeyRecord('SYNTHETIC-KEY-TEXT')).toThrow(
      'The stored sealing key is not valid. It was left as it is.',
    );
  });
});

function entry(changes: Record<string, unknown>): Record<string, unknown> {
  return { provider: 'openai', account: 'digest', revision: 1, ...changes };
}
