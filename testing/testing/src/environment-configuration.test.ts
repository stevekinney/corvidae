import { afterEach, describe, expect, test } from 'bun:test';
import { environmentConfiguration } from './environment-configuration.ts';

const originalValues = new Map<string, string | undefined>();

function setEnvironment(name: string, value: string | undefined): void {
  if (!originalValues.has(name)) originalValues.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  for (const [name, value] of originalValues) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  originalValues.clear();
});

describe('environmentConfiguration', () => {
  test('the seam audit update is enabled only by its exact flag', () => {
    setEnvironment('CINDER_UPDATE_SEAM_AUDIT', 'true');
    expect(environmentConfiguration().cinderUpdateSeamAudit).toBe(false);
    setEnvironment('CINDER_UPDATE_SEAM_AUDIT', '1');
    expect(environmentConfiguration().cinderUpdateSeamAudit).toBe(true);
  });
  test('resolves the selected environment names on every call', () => {
    setEnvironment('CINDER_VISUAL_DIFF', 'off');
    expect(environmentConfiguration().cinderVisualDiff).toBe('off');

    setEnvironment('CINDER_VISUAL_DIFF', 'capture');
    expect(environmentConfiguration().cinderVisualDiff).toBe('capture');
  });

  test('ignores undeclared environment names that normalize to another key', () => {
    setEnvironment('CINDER_VISUAL_DIFF_EXTRA', 'capture');
    setEnvironment('CINDER_VISUAL_DIFF', undefined);

    expect(environmentConfiguration().cinderVisualDiff).toBeUndefined();
  });
});

test('snapshot updates retain the exact one flag convention', () => {
  for (const value of [undefined, '', '0', 'true', '1']) {
    setEnvironment('CINDER_UPDATE_SNAPSHOTS', value);
    expect(environmentConfiguration().cinderUpdateSnapshots).toBe(value === '1');
  }
});

test('the browser smoke flag is read from WEFT_BROWSER_SMOKE', () => {
  setEnvironment('WEFT_BROWSER_SMOKE', '1');
  expect(environmentConfiguration().weftBrowserSmoke).toBe('1');

  setEnvironment('WEFT_BROWSER_SMOKE', undefined);
  expect(environmentConfiguration().weftBrowserSmoke).toBeUndefined();
});

test('the supplied PostgreSQL URL is read from WEFT_TEST_POSTGRES_URL', () => {
  setEnvironment('WEFT_TEST_POSTGRES_URL', 'postgres://localhost:5432/weft');
  expect(environmentConfiguration().weftTestPostgresUrl).toBe('postgres://localhost:5432/weft');

  setEnvironment('WEFT_TEST_POSTGRES_URL', undefined);
  expect(environmentConfiguration().weftTestPostgresUrl).toBeUndefined();
});
