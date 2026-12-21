import { describe, expect, it } from 'bun:test';
import {
  classifyProviderFailure,
  isProviderFailureCode,
  parseBillingSelection,
  parseProviderCapability,
  ProviderFailure,
  type BillingSelection,
} from './index.ts';
import { exampleCapability } from './testing.ts';

const secret = 'sk-test-throwaway-0123456789';

const selection: BillingSelection = {
  selectionId: 'selection-1',
  connectionId: 'connection-1',
  mode: 'api-key',
  billing: 'api-key',
  accountId: 'account-1',
  generation: 1,
};

function issuesOf(result: { ok: boolean; issues?: unknown }): string {
  return JSON.stringify((result as { issues?: unknown }).issues ?? []);
}

describe('parseBillingSelection', () => {
  it('accepts a complete selection', () => {
    expect(parseBillingSelection(selection)).toEqual({ ok: true, value: selection });
  });

  for (const [name, input] of [
    ['null', null],
    ['an array', []],
    ['text', 'selection'],
  ] as const) {
    it(`rejects ${name}`, () => {
      expect(parseBillingSelection(input)).toEqual({
        ok: false,
        issues: [{ code: 'not-an-object', path: '*' }],
      });
    });
  }

  for (const field of Object.keys(selection)) {
    it(`rejects a truncated selection without ${field}`, () => {
      const { [field as keyof typeof selection]: _dropped, ...rest } = selection;
      const result = parseBillingSelection(rest);
      expect(result.ok).toBe(false);
      expect(issuesOf(result)).toContain(`"missing-field","path":"${field}"`);
    });

    it(`rejects a wrong type for ${field}`, () => {
      const result = parseBillingSelection({ ...selection, [field]: {} });
      expect(result.ok).toBe(false);
      expect(issuesOf(result)).toContain(`"invalid-value","path":"${field}"`);
    });

    it(`rejects a raw secret in ${field} without echoing it`, () => {
      const result = parseBillingSelection({ ...selection, [field]: secret });
      expect(result.ok).toBe(false);
      expect(issuesOf(result)).toContain(`"raw-secret","path":"${field}"`);
      expect(JSON.stringify(result)).not.toContain(secret);
    });
  }

  it('rejects a generation that is negative, fractional, unsafe or text', () => {
    for (const generation of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', Number.NaN]) {
      const result = parseBillingSelection({ ...selection, generation });
      expect(issuesOf(result)).toContain('"invalid-value","path":"generation"');
    }
  });

  it('rejects an unknown field and a value outside the modes', () => {
    expect(issuesOf(parseBillingSelection({ ...selection, token: 'x' }))).toContain(
      'unknown-field',
    );
    expect(issuesOf(parseBillingSelection({ ...selection, mode: 'oauth' }))).toContain(
      '"invalid-value","path":"mode"',
    );
  });

  it('rejects contradictory modes and billing sources', () => {
    for (const [mode, billing] of [
      ['none', 'api-key'],
      ['api-key', 'plan'],
    ]) {
      const result = parseBillingSelection({ ...selection, mode, billing });
      expect(issuesOf(result)).toContain('contradictory-combination');
    }
  });

  it('rejects a secret under an unknown field without echoing the field name', () => {
    const result = parseBillingSelection({ ...selection, [secret]: secret });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

describe('parseProviderCapability', () => {
  it('accepts a complete declaration and defaults the grants', () => {
    const { grants: _grants, ...withoutGrants } = exampleCapability();
    const parsed = parseProviderCapability(withoutGrants);
    expect(parsed.ok && parsed.value.grants).toEqual([]);
    expect(parseProviderCapability(exampleCapability())).toEqual({
      ok: true,
      value: exampleCapability(),
    });
  });

  it('treats an own undefined grants like an absent one', () => {
    const parsed = parseProviderCapability({ ...exampleCapability(), grants: undefined });
    expect(parsed.ok && parsed.value.grants).toEqual([]);
  });

  it('ignores an inherited grants, whatever it holds', () => {
    for (const inherited of ['not-a-list', 7, { length: 1 }, [secret]]) {
      const input = Object.create({ grants: inherited }) as Record<string, unknown>;
      for (const [key, value] of Object.entries(exampleCapability())) {
        if (key !== 'grants') input[key] = value;
      }
      const parsed = parseProviderCapability(input);
      expect(parsed.ok && parsed.value.grants).toEqual([]);
    }
  });

  it('treats an inherited value on a required field as missing', () => {
    for (const field of [
      'provider',
      'provenance',
      'deployments',
      'workloads',
      'billing',
      'modes',
    ]) {
      const input = Object.create({ [field]: exampleCapability()[field as 'provider'] }) as Record<
        string,
        unknown
      >;
      for (const [key, value] of Object.entries(exampleCapability())) {
        if (key !== field) input[key] = value;
      }
      expect(issuesOf(parseProviderCapability(input))).toContain(
        `"missing-field","path":"${field}"`,
      );
    }
    for (const field of Object.keys(selection)) {
      const input = Object.create({ [field]: selection[field as 'mode'] }) as Record<
        string,
        unknown
      >;
      for (const [key, value] of Object.entries(selection)) {
        if (key !== field) input[key] = value;
      }
      expect(issuesOf(parseBillingSelection(input))).toContain(`"missing-field","path":"${field}"`);
    }
  });

  it('treats an own undefined required field as missing', () => {
    for (const field of [
      'provider',
      'provenance',
      'deployments',
      'workloads',
      'billing',
      'modes',
    ]) {
      const result = parseProviderCapability({ ...exampleCapability(), [field]: undefined });
      expect(issuesOf(result)).toContain(`"missing-field","path":"${field}"`);
    }
    for (const field of Object.keys(selection)) {
      const result = parseBillingSelection({ ...selection, [field]: undefined });
      expect(issuesOf(result)).toContain(`"missing-field","path":"${field}"`);
    }
  });

  it('rejects non-objects', () => {
    expect(parseProviderCapability(null).ok).toBe(false);
    expect(parseProviderCapability([exampleCapability()]).ok).toBe(false);
  });

  for (const field of ['provider', 'provenance', 'deployments', 'workloads', 'billing', 'modes']) {
    it(`rejects a truncated declaration without ${field}`, () => {
      const copy: Record<string, unknown> = { ...exampleCapability() };
      delete copy[field];
      expect(issuesOf(parseProviderCapability(copy))).toContain(
        `"missing-field","path":"${field}"`,
      );
    });
  }

  for (const field of ['deployments', 'workloads', 'billing', 'modes']) {
    it(`rejects an empty, duplicated, unknown or mistyped ${field}`, () => {
      for (const value of [[], ['saas', 'saas'], ['nowhere'], 'saas', [7]]) {
        const result = parseProviderCapability({ ...exampleCapability(), [field]: value });
        expect(result.ok).toBe(false);
      }
    });
  }

  it('rejects an empty provenance and a raw secret in a list', () => {
    expect(issuesOf(parseProviderCapability({ ...exampleCapability(), provenance: '' }))).toContain(
      '"invalid-value","path":"provenance"',
    );
    const result = parseProviderCapability({ ...exampleCapability(), grants: [secret] });
    expect(issuesOf(result)).toContain('"raw-secret","path":"grants"');
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('rejects an unknown field', () => {
    expect(issuesOf(parseProviderCapability({ ...exampleCapability(), extra: 1 }))).toContain(
      'unknown-field',
    );
  });

  it('rejects plan billing without the plan mode', () => {
    const result = parseProviderCapability({
      ...exampleCapability(),
      billing: ['plan'],
      modes: ['api-key'],
    });
    expect(issuesOf(result)).toContain('contradictory-combination');
  });
});

describe('provider failure codes', () => {
  it('maps a ProviderFailure and an own known code to their stable code', () => {
    expect(classifyProviderFailure(new ProviderFailure('quota-exhausted'))).toBe('quota-exhausted');
    expect(classifyProviderFailure({ code: 'reauthorize' })).toBe('reauthorize');
    expect(new ProviderFailure('transient').message).toBe('transient');
  });

  it('fails closed to an uncertain completion for anything else', () => {
    for (const thrown of [
      new Error(secret),
      { code: 'ECONNRESET' },
      { code: 7 },
      Object.create({ code: 'transient' }),
      secret,
      null,
      undefined,
    ]) {
      expect(classifyProviderFailure(thrown)).toBe('uncertain-completion');
    }
  });

  it('recognizes exactly the stable codes', () => {
    expect(isProviderFailureCode('quota-exhausted')).toBe(true);
    expect(isProviderFailureCode('quota')).toBe(false);
    expect(isProviderFailureCode(undefined)).toBe(false);
  });
});
