import { describe, expect, test } from 'bun:test';

import { stringify, stringifyOrNull } from './stringify.ts';

describe('stringify', () => {
  test('returns strings unchanged and empty values as an empty string', () => {
    expect(stringify('already formatted')).toBe('already formatted');
    expect(stringify(null)).toBe('');
    expect(stringify(undefined)).toBe('');
  });

  test('serializes JSON values with the requested indentation', () => {
    expect(stringify({ name: 'Cinder' }, 0)).toBe('{"name":"Cinder"}');
  });

  test('respects custom serialization and repeated references', () => {
    const shared = { value: 1 };
    expect(stringify({ first: shared, second: shared }, 0)).toBe(
      '{"first":{"value":1},"second":{"value":1}}',
    );
    expect(stringify({ toJSON: () => ({ visible: true }) }, 0)).toBe('{"visible":true}');
  });

  test('falls back for primitive values that JSON cannot serialize', () => {
    expect(stringify(1n)).toBe('1');
    expect(stringify(Symbol.for('demo'))).toBe('Symbol(demo)');
  });

  test('reports unserializable object values without throwing', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;

    expect(stringify(circular)).toBe('[Unserializable value]');
  });
});

describe('stringifyOrNull', () => {
  test('returns null for empty and unserializable values', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;

    expect(stringifyOrNull(null)).toBeNull();
    expect(stringifyOrNull(undefined)).toBeNull();
    expect(stringifyOrNull(circular)).toBeNull();
  });

  test('returns strings unchanged and serializes JSON values', () => {
    expect(stringifyOrNull('already formatted')).toBe('already formatted');
    expect(stringifyOrNull({ name: 'Cinder' }, 0)).toBe('{"name":"Cinder"}');
  });

  test('respects custom serialization and repeated references without extra property reads', () => {
    let reads = 0;
    const shared = {
      get value() {
        reads++;
        return 1;
      },
    };
    expect(stringifyOrNull({ first: shared, second: shared }, 0)).toBe(
      '{"first":{"value":1},"second":{"value":1}}',
    );
    expect(reads).toBe(2);
    const circular: { self?: unknown; toJSON: () => unknown } = {
      toJSON: () => ({ visible: true }),
    };
    circular.self = circular;
    expect(stringifyOrNull(circular, 0)).toBe('{"visible":true}');
  });
});
