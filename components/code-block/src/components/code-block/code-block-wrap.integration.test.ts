/// <reference lib="dom" />
/**
 * The wrap step over any token layout (COR-3470): it only moves whole nodes that sit next to a word
 * box in reading order, never one that holds the box. So the code's text is unchanged, nothing
 * throws, and a browser keeps the highlighted HTML the server drew.
 */
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

import { allowBreaksAtPunctuation } from './code-block-lines.ts';

setupHappyDom();

const {
  default: Fixture,
  highlight,
  layouts,
} = await import('../../test/fixtures/code-block-wrap-layouts-fixture.svelte');

const FIXTURE_SOURCE = join(
  import.meta.dir,
  '..',
  '..',
  'test',
  'fixtures',
  'code-block-wrap-layouts-fixture.svelte',
);

// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(FIXTURE_SOURCE);
const serverHtml = await renderSvelteOnServer(FIXTURE_SOURCE);

const name = ({ path, theme, code }: (typeof layouts)[number]) => `${path} ${theme} ${code}`;

test('every layout stays highlighted, with its text, through hydration', async () => {
  const result = hydrateServerHtml(Fixture, serverHtml, {});
  await tick();
  try {
    const blocks = [...result.container.querySelectorAll('.cinder-code-block')];
    expect(blocks).toHaveLength(layouts.length);
    const lost = layouts.filter((layout, index) => {
      const shown = blocks[index]?.querySelector('pre.shiki');
      return shown?.textContent !== layout.code;
    });

    expect(lost.map(name)).toEqual([]);
    expect(result.warnings).toEqual([]);
    // The wrap step ran: this is not the server's HTML left untouched.
    expect(result.container.querySelector('.cinder-code-block__word')).not.toBeNull();
  } finally {
    await result.cleanup();
  }
});

/** Every visible character with the token style it is drawn in. */
function paint(container: HTMLElement): string {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let drawn = '';
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const style = node.parentElement?.closest('span[style]')?.getAttribute('style') ?? '';
    for (const character of node.textContent ?? '') {
      if (/\S/.test(character)) drawn += `${character} ${style};`;
    }
  }
  return drawn;
}

test('every layout wraps in its own colors without throwing, and its undo restores it', () => {
  const failed = layouts.filter(({ code, theme }) => {
    const container = document.createElement('div');
    container.innerHTML = highlight(code, theme);
    const before = paint(container);
    const unchanged = () => container.textContent === code && paint(container) === before;
    try {
      const undo = allowBreaksAtPunctuation(container);
      if (!unchanged()) return true;
      if (typeof undo === 'function') undo();
    } catch {
      return true;
    }
    return !unchanged() || container.querySelector('wbr') !== null;
  });

  expect(failed.map(name)).toEqual([]);
});
