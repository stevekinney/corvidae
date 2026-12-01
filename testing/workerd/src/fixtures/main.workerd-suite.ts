import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import { env } from 'cloudflare:workers';
import { label } from 'virtual:workerd-testing-fixture-dependency';

type CounterNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string): Promise<Response> };
};

const events: string[] = [];

describe('hook order', () => {
  beforeAll(() => events.push('group beforeAll 1'));
  beforeAll(() => events.push('group beforeAll 2'));
  afterAll(() => events.push('group afterAll'));
  beforeEach(() => events.push('group beforeEach 1'));
  beforeEach(() => events.push('group beforeEach 2'));
  afterEach(() => events.push('group afterEach 1'));
  afterEach(() => events.push('group afterEach 2'));

  describe('nested', () => {
    beforeAll(() => events.push('nested beforeAll'));
    afterAll(() => events.push('nested afterAll'));
    beforeEach(() => events.push('nested beforeEach'));
    afterEach(() => events.push('nested afterEach'));

    test('first', () => {
      events.push('first');
    });
    test('second', () => {
      events.push('second');
    });
  });

  test('matches the order bun test uses', () => {
    expect(events).toEqual([
      'group beforeAll 1',
      'group beforeAll 2',
      'nested beforeAll',
      'group beforeEach 1',
      'group beforeEach 2',
      'nested beforeEach',
      'first',
      'nested afterEach',
      'group afterEach 1',
      'group afterEach 2',
      'group beforeEach 1',
      'group beforeEach 2',
      'nested beforeEach',
      'second',
      'nested afterEach',
      'group afterEach 1',
      'group afterEach 2',
      'nested afterAll',
      'group beforeEach 1',
      'group beforeEach 2',
    ]);
  });
});

describe('a stub opened in beforeAll', () => {
  let stub: ReturnType<CounterNamespace['get']>;

  beforeAll(() => {
    const namespace = env['COUNTER'] as CounterNamespace;
    stub = namespace.get(namespace.idFromName('shared'));
  });

  test('serves the first case', async () => {
    const response = await stub.fetch('https://counter.test/');
    expect(await response.text()).toBe('1');
  });

  test('serves a later case', async () => {
    const response = await stub.fetch('https://counter.test/');
    expect(await response.text()).toBe('2');
  });
});

describe('matchers', () => {
  test('toBe, toEqual and toStrictEqual', () => {
    expect(1).toBe(1);
    expect({ a: [1, { b: 2 }] }).toEqual({ a: [1, { b: 2 }] });
    expect({ a: 1 }).toStrictEqual({ a: 1 });
  });
  test('toContain and toHaveLength', () => {
    expect([1, 2]).toContain(2);
    expect('workerd').toContain('work');
    expect([1, 2]).toHaveLength(2);
  });
  test('null, undefined and truthiness', () => {
    expect(null).toBeNull();
    expect(0).toBeDefined();
    expect(undefined).toBeUndefined();
    expect('x').toBeTruthy();
    expect('').toBeFalsy();
  });
  test('toMatchObject and toThrow', () => {
    expect({ a: 1, b: 2 }).toMatchObject({ a: 1 });
    expect(() => {
      throw new Error('expected failure');
    }).toThrow('expected failure');
  });
  test('not', () => {
    expect(1).not.toBe(2);
    expect([1]).not.toContain(2);
  });
  test('a rejection is tested with try and catch', async () => {
    let caught: unknown;
    try {
      await Promise.reject(new Error('rejected'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('rejected');
  });
});

describe('mocks', () => {
  test('spyOn records calls on an existing method', () => {
    const target = { greet: (name: string) => `hello ${name}` };
    const spy = spyOn(target, 'greet');
    expect(target.greet('workerd')).toBe('hello workerd');
    expect(spy).toHaveBeenCalledWith('workerd');
  });
  test('mock builds a recording function', () => {
    const double = mock((value: number) => value * 2);
    expect(double(2)).toBe(4);
    expect(double).toHaveBeenCalledTimes(1);
  });
});

test('modules replaces a module the suite imports', () => {
  expect(label).toBe('substitute');
});
