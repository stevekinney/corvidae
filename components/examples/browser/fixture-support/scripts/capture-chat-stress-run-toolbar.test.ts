import { describe, expect, test } from 'bun:test';

import { prepareManifest } from '@lostgradient/testing/browser/prepare-manifest';
import { handleFixtureRequest } from '@lostgradient/testing/browser/server';

import { runToolbarGuardFor, stressFixtureServerOptions } from './capture-chat-stress.ts';
import { defaultManifestLayout } from './prepare-manifest.ts';

test('the stress server reads the prepared fixture manifest', async () => {
  await prepareManifest(defaultManifestLayout);
  const options = stressFixtureServerOptions('/unused');
  const response = await handleFixtureRequest(
    new Request('http://localhost/ready'),
    options.manifestPath,
    async () => '',
  );
  expect(response?.status).toBe(200);
});

describe('run toolbar paint guard', () => {
  test('a narrow composer, which hides the word on purpose, needs only the clock painted', () => {
    // 320px profile: the composer is under the 21.99rem container query that hides "Running".
    const narrow = runToolbarGuardFor(18);
    expect(narrow.items.map((item) => item.name)).toEqual(['clock']);
    expect(narrow.apart).toEqual([]);
  });

  test('a wider composer still needs the word and the clock painted apart', () => {
    const wide = runToolbarGuardFor(30);
    expect(wide.items.map((item) => item.name)).toEqual(['word', 'clock']);
    expect(wide.apart).toEqual([['word', 'clock']]);
  });
});
