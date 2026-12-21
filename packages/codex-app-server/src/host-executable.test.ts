import { expect, test } from 'bun:test';

import { CodexHostUnavailableError } from './errors.ts';
import { locateCodexExecutable, requirePinnedCodex } from './host-executable.ts';
import { parseCodexVersionOutput } from './host-version-output.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

function thrownBy(body: () => unknown): unknown {
  try {
    body();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to throw.');
}

function fixture(versions: Record<string, string | undefined>) {
  const probed: string[] = [];
  return {
    probed,
    isExecutable: async (executable: string) => executable in versions,
    probe: async (executable: string) => {
      probed.push(executable);
      return versions[executable];
    },
  };
}

// spawn-free: the probe and the executable check are injected fakes.
test('the first candidate at the pinned release is ready, and later ones are never probed', async () => {
  const host = fixture({
    '/first/codex': PINNED_CODEX_VERSION,
    '/second/codex': PINNED_CODEX_VERSION,
  });
  const found = await locateCodexExecutable({
    candidates: ['/first/codex', '/second/codex'],
    ...host,
  });
  expect(found).toEqual({
    status: 'ready',
    executable: '/first/codex',
    version: PINNED_CODEX_VERSION,
  });
  expect(host.probed).toEqual(['/first/codex']);
});

// spawn-free: the probe and the executable check are injected fakes.
test('a pinned binary after an incompatible one wins; with none pinned the first incompatible is reported', async () => {
  const mixed = fixture({ '/old/codex': '0.1.0', '/pinned/codex': PINNED_CODEX_VERSION });
  expect(
    await locateCodexExecutable({ candidates: ['/old/codex', '/pinned/codex'], ...mixed }),
  ).toMatchObject({ status: 'ready', executable: '/pinned/codex' });

  const none = fixture({ '/old/codex': '0.1.0', '/newer/codex': '99.0.0' });
  expect(
    await locateCodexExecutable({ candidates: ['/old/codex', '/newer/codex'], ...none }),
  ).toEqual({ status: 'incompatible', executable: '/old/codex', version: '0.1.0' });
});

// spawn-free: the probe and the executable check are injected fakes.
test('a binary that reports no readable version is incompatible, not missing', async () => {
  const host = fixture({ '/garbled/codex': undefined });
  expect(await locateCodexExecutable({ candidates: ['/garbled/codex'], ...host })).toEqual({
    status: 'incompatible',
    executable: '/garbled/codex',
    version: undefined,
  });
});

// spawn-free: the probe and the executable check are injected fakes.
test('a path that is not an executable is missing and is never probed', async () => {
  const host = fixture({});
  expect(
    await locateCodexExecutable({ candidates: ['/nowhere/codex', undefined], ...host }),
  ).toEqual({ status: 'missing' });
  expect(host.probed).toEqual([]);
});

// spawn-free: the probe and the executable check are injected fakes.
test('a relative candidate is a TypeError before anything is probed', async () => {
  const host = fixture({ '/pinned/codex': PINNED_CODEX_VERSION });
  const failure = await locateCodexExecutable({
    candidates: ['/pinned/codex', 'codex'],
    ...host,
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(TypeError);
  expect(host.probed).toEqual([]);
});

// spawn-free: the probe and the executable check are injected fakes.
test('the release to require is the one the caller names', async () => {
  const host = fixture({ '/old/codex': '0.1.0' });
  expect(
    await locateCodexExecutable({ candidates: ['/old/codex'], release: '0.1.0', ...host }),
  ).toMatchObject({ status: 'ready', version: '0.1.0' });
});

test('requirePinnedCodex refuses anything but a ready binary with a typed reason', () => {
  expect(
    requirePinnedCodex({ status: 'ready', executable: '/pinned/codex', version: '0.174.0' }),
  ).toEqual({ executable: '/pinned/codex', version: '0.174.0' });
  const missing = thrownBy(() => requirePinnedCodex({ status: 'missing' }));
  expect(missing).toBeInstanceOf(CodexHostUnavailableError);
  expect((missing as CodexHostUnavailableError).reason).toBe('executable-missing');
  const wrong = thrownBy(() =>
    requirePinnedCodex({ status: 'incompatible', executable: '/old/codex', version: '0.1.0' }),
  );
  expect((wrong as CodexHostUnavailableError).reason).toBe('version-mismatch');
});

test('version output parses only a single well-formed codex-cli line', () => {
  expect(parseCodexVersionOutput('codex-cli 0.174.0\n')).toBe('0.174.0');
  expect(parseCodexVersionOutput('codex-cli 0.175.0-alpha.1\n')).toBe('0.175.0-alpha.1');
  // Truncated, malformed and contradictory output.
  expect(parseCodexVersionOutput('')).toBeUndefined();
  expect(parseCodexVersionOutput('codex-cli')).toBeUndefined();
  expect(parseCodexVersionOutput('codex-cli 0.17')).toBeUndefined();
  expect(parseCodexVersionOutput('codex 0.174.0')).toBeUndefined();
  expect(parseCodexVersionOutput('codex-cli 0.174.0\ncodex-cli 0.1.0\n')).toBeUndefined();
  expect(parseCodexVersionOutput('warning: update available\ncodex-cli 0.174.0\n')).toBeUndefined();
});
