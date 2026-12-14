/**
 * Tests for note-part.svelte: the lines a run leaves under a message (memory written, a wakeup,
 * a child run, why the run stopped).
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { NoteMessagePart } from '../../utilities/types.ts';

setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');
const { default: NotePart } = await import('./note-part.svelte');
const { default: ChatMessagePartsRenderer } = await import('../chat-message-parts-renderer.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function show(part: NoteMessagePart): HTMLElement {
  const { container } = render(NotePart, { props: { note: part } });
  return container;
}

describe('NotePart', () => {
  test('a memory record reads Remembered with its collection and class, and links when it can', () => {
    const container = show({
      type: 'note',
      key: 'm:note:memory:r1',
      kind: 'memory',
      id: 'memory:r1',
      recordId: 'r1',
      collection: 'preferences',
      memoryClass: 'episodic',
      href: '/agents/helper/memories',
    });
    expect(container.textContent).toContain('Remembered');
    // The collection and the class are two elements, never joined by a separator glyph.
    expect(container.querySelector('.chat-note__collection')?.textContent).toBe('preferences');
    expect(container.querySelector('.chat-note__memory-class')?.textContent).toBe('episodic');
    expect(container.textContent).not.toContain(String.fromCodePoint(0xb7));
    const link = container.querySelector('a[data-chat-note-link]');
    expect(link?.getAttribute('href')).toBe('/agents/helper/memories');
  });

  test('a link inside the application keeps its query and fragment', () => {
    const container = show({
      type: 'note',
      key: 'm:note:memory:r2',
      kind: 'memory',
      id: 'memory:r2',
      recordId: 'r2',
      collection: 'c',
      memoryClass: 'semantic',
      href: '/agents/helper/memories?class=semantic#r2',
    });
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '/agents/helper/memories?class=semantic#r2',
    );
  });

  test('a link that leaves the application is not rendered', () => {
    for (const href of [
      'https://example.com/x',
      '//example.com/x',
      'javascript:alert(1)',
      // A browser reads a backslash as a slash, and drops a tab: both become `//evil.example`.
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      '/\\/evil.example',
    ]) {
      const container = show({
        type: 'note',
        key: `m:note:${href}`,
        kind: 'memory',
        id: 'memory:r1',
        recordId: 'r1',
        collection: 'c',
        memoryClass: 'semantic',
        href,
      });
      expect(container.querySelector('a')).toBeNull();
      cleanup();
    }
  });

  test('a wakeup reads Will continue at with a machine-readable time and its note', () => {
    const wakeAt = Date.UTC(2031, 0, 2, 15, 40);
    const container = show({
      type: 'note',
      key: 'm:note:wakeup:r:1',
      kind: 'wakeup',
      id: 'wakeup:r:1',
      wakeAt,
      note: 'check the deploy',
    });
    expect(container.textContent).toContain('Will continue at');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      new Date(wakeAt).toISOString(),
    );
    expect(container.textContent).toContain('check the deploy');
  });

  test('a child run is a card with its agent, its status and a link to the run', () => {
    const container = show({
      type: 'note',
      key: 'm:note:child:c1',
      kind: 'child-run',
      id: 'child:c1',
      childRunId: 'c1',
      agentName: 'researcher',
      status: 'failed',
      href: '/runs/c1',
    });
    const card = container.querySelector('[data-kind="child-run"]');
    expect(card?.getAttribute('data-status')).toBe('failed');
    expect(card?.textContent).toContain('researcher');
    expect(card?.textContent).toContain('Failed');
    expect(card?.querySelector('a')?.getAttribute('href')).toBe('/runs/c1');
  });

  test('a Codex card carries its credential, activity details, and the current review link', () => {
    const container = show({
      type: 'note',
      key: 'm:note:child:codex1',
      kind: 'child-run',
      id: 'child:codex1',
      childRunId: 'codex1',
      agentName: 'Codex',
      status: 'running',
      billing: 'plan-token',
      activity: [
        {
          id: 'item-1',
          kind: 'command',
          text: 'Ran bun test (exit 1)',
          detail: 'one failure',
          durationMs: 470,
        },
        {
          id: 'item-2',
          kind: 'file',
          text: 'Changed readme.md',
          detail: '-old\n+new',
          added: 1,
          removed: 1,
        },
      ],
      review: { subject: 'Asked to run bun test', href: '/reviews?review=bureau%3Areview-1' },
    });
    expect(container.textContent).toContain('On your ChatGPT plan');
    expect(container.textContent).toContain('Waiting on you');
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '/reviews?review=bureau%3Areview-1',
    );
    expect(container.querySelector('details pre')?.textContent).toBe('one failure');
    expect(container.querySelector('pre .added')?.textContent?.trim()).toBe('+new');
    expect(container.querySelector('pre .removed')?.textContent?.trim()).toBe('-old');
  });

  test('a stop reads Stopped with the reason', () => {
    const container = show({
      type: 'note',
      key: 'm:note:stopped',
      kind: 'stopped',
      id: 'stopped',
      reason: 'Budget exceeded: max calls 1',
    });
    expect(container.textContent).toContain('Stopped');
    expect(container.textContent).toContain('Budget exceeded: max calls 1');
  });

  test('a notice is a muted status line with an info glyph and no Stopped label', () => {
    const container = show({
      type: 'note',
      key: 'm:note:ended',
      kind: 'stopped',
      id: 'ended',
      reason: 'The server restarted before this reply finished.',
      notice: true,
    });
    const note = container.querySelector('[data-kind="stopped"]');
    expect(note?.hasAttribute('data-notice')).toBe(true);
    expect(note?.hasAttribute('data-failed')).toBe(false);
    expect(note?.querySelector('svg.lucide-info')).not.toBeNull();
    expect(note?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(note?.querySelector('[role="status"]')?.textContent).toBe(
      'The server restarted before this reply finished.',
    );
    expect(container.textContent).not.toContain('Stopped');
  });

  test('a failed stop stays a danger line when it is also marked a notice', () => {
    const container = show({
      type: 'note',
      key: 'm:note:failed-notice',
      kind: 'stopped',
      id: 'failed-notice',
      reason: 'The run failed.',
      failed: true,
      notice: true,
    });
    const note = container.querySelector('[data-kind="stopped"]');
    expect(note?.hasAttribute('data-failed')).toBe(true);
    expect(note?.hasAttribute('data-notice')).toBe(false);
    expect(note?.querySelector('svg.lucide-circle-alert')).not.toBeNull();
  });
});

describe('NotePart through the parts renderer', () => {
  test('is rendered by the default renderer, after the body that precedes it', () => {
    const { container } = render(ChatMessagePartsRenderer, {
      props: {
        parts: [
          { type: 'markdown', key: 'm:body', content: 'Noted.', streaming: false, expanded: true },
          {
            type: 'note',
            key: 'm:note:memory:r1',
            kind: 'memory',
            id: 'memory:r1',
            recordId: 'r1',
            collection: 'preferences',
            memoryClass: 'episodic',
          },
        ],
      },
    });
    expect(container.querySelector('[data-cinder-unhandled-part]')).toBeNull();
    expect(container.querySelector('[data-kind="memory"]')?.textContent).toContain('Remembered');
  });
});
