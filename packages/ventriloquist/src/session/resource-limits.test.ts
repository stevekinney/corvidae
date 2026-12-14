import { describe, expect, test } from 'bun:test';

import { ResourceDeclarationError } from './resource-declaration.ts';
import {
  CORE_ENFORCED_LIMITS,
  RESOURCE_LIMIT_NAMES,
  parseResourceLimits,
  readBackendUsage,
  unenforcedLimits,
} from './resource-limits.ts';

function refusal(value: unknown): ResourceDeclarationError {
  try {
    parseResourceLimits(value);
  } catch (error) {
    if (error instanceof ResourceDeclarationError) return error;
    throw error;
  }
  throw new Error('the limits were accepted');
}

describe('valid limits', () => {
  test('every known limit is accepted as a positive whole number', () => {
    const declared = {
      wallClockMilliseconds: 60_000,
      totalOutputBytes: 1_048_576,
      cpuMilliseconds: 30_000,
      memoryBytes: 536_870_912,
      processCount: 64,
    };
    expect(parseResourceLimits(declared)).toEqual(declared);
    expect(Object.keys(declared).toSorted()).toEqual([...RESOURCE_LIMIT_NAMES].toSorted());
  });

  test('an absent field means no limit, and an empty declaration is allowed', () => {
    expect(parseResourceLimits({})).toEqual({});
    expect(parseResourceLimits({ totalOutputBytes: 1 })).toEqual({ totalOutputBytes: 1 });
  });

  test('the result is a frozen copy: changing the input afterwards changes nothing', () => {
    const input = { wallClockMilliseconds: 1_000 };
    const parsed = parseResourceLimits(input);
    input.wallClockMilliseconds = 1;
    expect(parsed.wallClockMilliseconds).toBe(1_000);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(() => {
      (parsed as { wallClockMilliseconds: number }).wallClockMilliseconds = 1;
    }).toThrow(TypeError);
  });
});

describe('malformed limits are refused with a typed error', () => {
  const cases: readonly (readonly [string, unknown, string])[] = [
    ['NaN', { wallClockMilliseconds: Number.NaN }, 'limits.wallClockMilliseconds'],
    ['infinity', { totalOutputBytes: Number.POSITIVE_INFINITY }, 'limits.totalOutputBytes'],
    ['a fraction', { cpuMilliseconds: 1.5 }, 'limits.cpuMilliseconds'],
    ['a negative number', { memoryBytes: -1 }, 'limits.memoryBytes'],
    ['negative zero', { processCount: -0 }, 'limits.processCount'],
    ['zero', { wallClockMilliseconds: 0 }, 'limits.wallClockMilliseconds'],
    ['a string', { wallClockMilliseconds: '1000' }, 'limits.wallClockMilliseconds'],
    ['a bigint', { totalOutputBytes: 10n }, 'limits.totalOutputBytes'],
    ['a boolean', { cpuMilliseconds: true }, 'limits.cpuMilliseconds'],
    ['null', { memoryBytes: null }, 'limits.memoryBytes'],
    ['an unsafe integer', { processCount: 2 ** 53 }, 'limits.processCount'],
    ['an unknown key', { diskBytes: 1_000 }, 'limits'],
    ['a key that differs in case', { WallClockMilliseconds: 1_000 }, 'limits'],
    ['an explicit undefined', { wallClockMilliseconds: undefined }, 'limits.wallClockMilliseconds'],
    ['an array', [1_000], 'limits'],
    ['a string declaration', '1000', 'limits'],
    ['null', null, 'limits'],
    ['undefined', undefined, 'limits'],
  ];

  test.each(cases)('%s', (_name, value, field) => {
    const error = refusal(value);
    expect(error.code).toBe('invalid-limits');
    expect(error.field).toBe(field);
  });

  test('a __proto__ key from JSON is not a limit', () => {
    expect(refusal(JSON.parse('{"__proto__":{"wallClockMilliseconds":1}}')).field).toBe('limits');
  });

  test('an accessor is refused unread', () => {
    let reads = 0;
    const hostile = {};
    Object.defineProperty(hostile, 'wallClockMilliseconds', {
      enumerable: true,
      get: () => (reads += 1),
    });
    expect(refusal(hostile).field).toBe('limits.wallClockMilliseconds');
    expect(reads).toBe(0);
  });
});

describe('which declared limits nothing enforces', () => {
  test('the core enforces wall clock and output bytes without the backend listing them', () => {
    expect([...CORE_ENFORCED_LIMITS]).toEqual(['wallClockMilliseconds', 'totalOutputBytes']);
    expect(
      unenforcedLimits({ wallClockMilliseconds: 1_000, totalOutputBytes: 10 }, undefined),
    ).toEqual([]);
  });

  test('a limit the backend does not list is named, in a stable order', () => {
    expect(
      unenforcedLimits({ processCount: 4, cpuMilliseconds: 1, memoryBytes: 1 }, [
        'cpuMilliseconds',
      ]),
    ).toEqual(['memoryBytes', 'processCount']);
    expect(unenforcedLimits({ cpuMilliseconds: 1 }, undefined)).toEqual(['cpuMilliseconds']);
    expect(unenforcedLimits({ cpuMilliseconds: 1 }, [])).toEqual(['cpuMilliseconds']);
  });

  test('no declared limits means nothing is unenforced', () => {
    expect(unenforcedLimits(undefined, undefined)).toEqual([]);
    expect(unenforcedLimits({}, [])).toEqual([]);
  });

  test('a backend list that is not a list lists nothing', () => {
    expect(
      unenforcedLimits({ cpuMilliseconds: 1 }, 'cpuMilliseconds' as unknown as readonly never[]),
    ).toEqual(['cpuMilliseconds']);
  });
});

describe('what a backend reports it used', () => {
  test('a measured figure is kept, zero included', () => {
    expect(readBackendUsage({ cpuMilliseconds: 0, peakMemoryBytes: 4096 })).toEqual({
      cpuMilliseconds: 0,
      peakMemoryBytes: 4096,
    });
  });

  test('a figure that is not a non-negative whole number is absent, never zero', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5', null, 2n, 2 ** 53]) {
      const read = readBackendUsage({ cpuMilliseconds: bad, peakMemoryBytes: bad });
      expect(Object.keys(read)).toEqual([]);
    }
  });

  test('nothing, or something that is not an object, reports nothing', () => {
    for (const reported of [undefined, null, 7, 'cpu'])
      expect(readBackendUsage(reported)).toEqual({});
  });

  test('an accessor is not invoked and an unknown figure is not copied', () => {
    let reads = 0;
    const hostile = { extra: 5 };
    Object.defineProperty(hostile, 'cpuMilliseconds', { get: () => (reads += 1) });
    expect(readBackendUsage(hostile)).toEqual({});
    expect(reads).toBe(0);
  });
});
