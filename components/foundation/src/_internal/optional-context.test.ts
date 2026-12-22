import { describe, expect, test } from 'bun:test';

import { optionalContext } from './optional-context.ts';

describe('optionalContext', () => {
  test('a standalone control never enters the strict getter', () => {
    let reads = 0;
    const get = optionalContext(
      () => ++reads,
      () => false,
    );
    expect(get()).toBeUndefined();
    expect(reads).toBe(0);
  });

  test('reads the current provider and its current value on every call', () => {
    let provided = false;
    let value: string | false | null = 'ready';
    const get = optionalContext(
      () => value,
      () => provided,
    );
    expect(get()).toBeUndefined();
    provided = true;
    expect(get()).toBe('ready');
    value = false;
    expect(get()).toBe(false);
    value = '';
    expect(get()).toBe('');
    value = null;
    expect(get()).toBeNull();
    provided = false;
    expect(get()).toBeUndefined();
  });

  test('a failing provider is not mistaken for a missing provider', () => {
    const get = optionalContext(
      () => {
        throw new Error('provider failed');
      },
      () => true,
    );
    expect(get).toThrow('provider failed');
  });
});
