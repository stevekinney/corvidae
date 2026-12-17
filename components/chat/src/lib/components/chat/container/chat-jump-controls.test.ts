/**
 * C#7 of the chat-stress sweep: at phone width Jump to latest covered the end of a waiting
 * approval's buttons, and it showed while the transcript sat where a waiting item's lift put it,
 * with nothing below to jump to. The page geometry is the browser's, so these read the rules.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const controls = await Bun.file(new URL('./chat-jump-controls.svelte', import.meta.url)).text();
const chat = await Bun.file(new URL('./chat.svelte', import.meta.url)).text();
const { default: ChatJumpControls } = await import('./chat-jump-controls.svelte');

afterEach(() => document.body.replaceChildren());

describe('Jump to latest on a phone', () => {
  test('forwards host labels to the mounted unread-message control', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const instance = mount(ChatJumpControls, {
      target,
      props: {
        showJumpButton: false,
        hasNewMessageIndicator: true,
        unreadCount: 2,
        displayUnreadCount: '2',
        hasLargeCount: false,
        labels: {
          jumpToLatest: 'Go to newest',
          jumpToNewMessages: (count: number) => `Open ${count} pending replies`,
          newMessages: (count: number) => `${count} pending replies`,
        },
      },
    });
    flushSync();

    const indicator = target.querySelector<HTMLButtonElement>('.chat-new-indicator');
    expect(indicator?.getAttribute('aria-label')).toBe('2 pending replies');
    expect(indicator?.textContent?.trim()).toBe('2 pending replies');
    unmount(instance);
  });

  test('floats above the composer with no height of its own, painted 32 px with a 44 px hit area', () => {
    expect(controls).toMatch(
      /\.chat-jump-dock\s*\{[^}]*position: absolute;[^}]*inset-block-end: calc\(100%/,
    );
    expect(controls).toMatch(
      /\.chat-jump-button\s*\{[^}]*width: var\(--_cinder-chat-jump-size, 2rem\);[^}]*height: var\(--_cinder-chat-jump-size, 2rem\);/,
    );
    expect(controls).toMatch(
      /\.chat-jump-button::before\s*\{[^}]*position: absolute;[^}]*inset: calc\([^;]*- 1px\);/,
    );
    // The trailing inset holds the hit area's overhang past the painted button, so a chat that
    // clips or ends at its edge never cuts the 44 px area.
    expect(controls).toMatch(
      /\.chat-jump-dock\[data-jump-latest\]\s*\{[^}]*padding-inline-end: calc\(\s*\(var\(--cinder-touch-target-min\) - var\(--_cinder-chat-jump-size, 2rem\)\) \/ 2 \+\s*var\(--cinder-space-1\)\s*\);/,
    );
    // The transcript gives up the band the button floats in, from the same two properties the
    // button reads, only while the button shows.
    expect(chat).toMatch(
      /\.chat-container\s*\{\s*--_cinder-chat-jump-size: 2rem;\s*--_cinder-chat-jump-offset: var\(--cinder-space-2\);\s*\}/,
    );
    expect(chat).toMatch(
      /\.chat-container\[data-jump-visible\] > \.chat-timeline\s*\{\s*margin-block-end: calc\(var\(--_cinder-chat-jump-size\) \+ var\(--_cinder-chat-jump-offset\)\);\s*\}/,
    );
    expect(chat).toContain("data-jump-visible={jumpButtonShown ? '' : undefined}");
    // The band is the button's, never the transcript's own: the plain rule reserves nothing.
    expect(chat).not.toMatch(/\n\s*\.chat-timeline\s*\{[^}]*margin-block-end/);
    // Nothing moves it back into the flow on a phone, where it would reserve a strip.
    expect(controls).not.toContain('@container (max-width: 30rem)');
  });

  test('stays hidden while the transcript sits where a waiting item lifted it', () => {
    expect(chat).toContain(
      'const jumpOffered = $derived(scrollState.showJumpButton && !attentionLifted);',
    );
    expect(chat).toContain(
      'const jumpButtonShown = $derived(jumpOffered && !approvalReminderShown);',
    );
    expect(chat).toContain('showJumpButton={jumpButtonShown}');
    // The lift sets it; only the transcript moving from where the lift left it, or nothing
    // waiting any more, clears it. A press inside the card does not, so the control never comes in
    // under the finger mid-press.
    expect(chat).toMatch(
      /scroller\.scrollTop \+= shift;\s*attentionLiftedTop = scroller\.scrollTop;\s*attentionLifted = true;/,
    );
    expect(chat).toMatch(
      /Math\.abs\(scroller\.scrollTop - attentionLiftedTop\) > 2\) \{\s*attentionLifted = false;/,
    );
    // A waiting approval's arrival placement holds it too, so the button's band never shrinks the
    // transcript under the card it is placing (COR-2327).
    expect(chat).toMatch(
      /attentionLifted = true;\s*attentionLiftedTop = scroller\.scrollTop;\s*const viewportBox = approvalArrivalBox\(scroller\);/,
    );
    expect(chat).toMatch(/if \(next === null\) attentionLifted = false;/);
    expect(chat).not.toMatch(/released = target !== null;\s*attentionLifted = false;/);
  });
});
