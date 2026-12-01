import { expect, test } from 'bun:test';

test('toBe', () => expect(1).toBe(2));
test('toEqual', () => expect({ a: 1 }).toEqual({ a: 2 }));
test('toStrictEqual', () => expect({ a: 1 }).toStrictEqual({ a: 2 }));
test('toContain', () => expect([1]).toContain(2));
test('toHaveLength', () => expect([1]).toHaveLength(2));
test('toBeNull', () => expect(1).toBeNull());
test('toBeDefined', () => expect(undefined).toBeDefined());
test('toBeUndefined', () => expect(1).toBeUndefined());
test('toBeTruthy', () => expect(0).toBeTruthy());
test('toBeFalsy', () => expect(1).toBeFalsy());
test('toMatchObject', () => expect({ a: 1 }).toMatchObject({ a: 2 }));
test('toThrow', () =>
  expect(() => {
    throw new Error('actual');
  }).toThrow('expected'));
test('not', () => expect(1).not.toBe(1));
test('rejects', () => expect(Promise.resolve(1)).rejects.toThrow());
test('resolves', () => expect(Promise.reject<number>(new Error('no'))).resolves.toBe(1));
test('toMatchSnapshot', () => expect({ a: 1 }).toMatchSnapshot());
