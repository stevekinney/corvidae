/// <reference lib="dom" />
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';

const entries = loadManifest();

test('VideoThumbnail names the wrapper, hides the video, and draws the unavailable state', async ({
  componentPage,
}) => {
  const entry = entries.find((candidate) => candidate.slug === 'video-thumbnail');
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  if (entry === undefined || fixture === undefined) {
    throw new Error('video-thumbnail must expose its assertion fixture');
  }
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture.name,
    fixtureContentHash: fixture.fixtureContentHash,
  });

  // The wrapper is the image: one named image, with the video inside it hidden.
  const resting = page.getByTestId('video-thumbnail-resting');
  const image = resting.getByRole('img', { name: 'Walkthrough recording' });
  await expect(image).toHaveClass(/cinder-video-thumbnail/);
  const media = image.locator('video');
  await expect(media).toHaveAttribute('aria-hidden', 'true');
  await expect(media).not.toHaveAttribute('aria-label', /.*/);
  await expect(media).toHaveAttribute('poster', /^data:image\/svg\+xml/);
  await expect(media).toHaveJSProperty('muted', true);
  await expect(media).toHaveJSProperty('controls', false);

  // A source with a disallowed scheme never loads: no video, a glyph in the inset, still named.
  const unavailable = page.getByTestId('video-thumbnail-unavailable');
  const blocked = unavailable.getByRole('img', { name: 'Blocked recording' });
  await expect(blocked).toHaveAttribute('data-cinder-unavailable', '');
  await expect(blocked.locator('video')).toHaveCount(0);
  const glyph = blocked.locator('.cinder-video-thumbnail__fallback > svg.lucide-video-off');
  await expect(glyph).toBeVisible();
  const [boxBounds, glyphBounds] = await Promise.all([blocked.boundingBox(), glyph.boundingBox()]);
  if (boxBounds === null || glyphBounds === null) throw new Error('Expected both boxes to lay out');
  // The glyph sits on the centre lines of the inset.
  expect(
    Math.abs(glyphBounds.x + glyphBounds.width / 2 - (boxBounds.x + boxBounds.width / 2)),
  ).toBeLessThan(1);
  expect(
    Math.abs(glyphBounds.y + glyphBounds.height / 2 - (boxBounds.y + boxBounds.height / 2)),
  ).toBeLessThan(1);

  // In a grid card an empty label makes the thumbnail decorative: no image role, hidden wrapper,
  // and the card's link still carries the name.
  const card = page.getByTestId('video-thumbnail-grid-item');
  await expect(card.getByRole('img')).toHaveCount(0);
  await expect(card.locator('.cinder-video-thumbnail')).toHaveAttribute('aria-hidden', 'true');
  await expect(card.locator('.cinder-video-thumbnail video')).toHaveAttribute(
    'aria-hidden',
    'true',
  );
  await expect(card.getByRole('link', { name: 'Walkthrough recording' })).toBeVisible();
});
