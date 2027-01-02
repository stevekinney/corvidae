/**
 * Brings what an agent's page has to say into view: the reason a save was refused, and the notice of
 * what to read before the next one (`agent-setup-notice.svelte`). Save may stand far below both. The
 * page moves only until the person acts on it themselves.
 */
import { notifyManager } from '@tanstack/svelte-query';
import { tick } from 'svelte';
import type { Attachment } from 'svelte/attachments';

/** What a person does to a page: by pointer, by key, or with a tool that only moves the focus. */
const ACTS = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'focusin'] as const;

/** A controller that aborts as soon as the person acts. Whoever asks for it aborts it when done. */
export function untilActed(): AbortController {
  const acted = new AbortController();
  for (const type of ACTS) {
    document.addEventListener(type, () => acted.abort(), { passive: true, signal: acted.signal });
  }
  return acted;
}

/**
 * Brings a reason into view and follows it: the agent is read again after a refusal, and what it says
 * to read first then opens above the reason and moves it.
 */
export const keepInView: Attachment<HTMLElement> = (reason) => {
  const show = () => reason.scrollIntoView?.({ block: 'nearest' });
  show();
  const acted = untilActed();
  const observer = new ResizeObserver(show);
  observer.observe(reason.closest('.ib-agent') ?? reason);
  acted.signal.addEventListener('abort', () => observer.disconnect());
  return () => acted.abort();
};

/**
 * Brings the top of `notice` into view, where its reason stands. What there is to read under it may be
 * taller than the page. One whose top stands in the upper half already is left where it is.
 */
export function showNoticeTop(notice: HTMLElement): void {
  const { top } = notice.getBoundingClientRect();
  const page = notice.closest('.weft-shell-outlet')?.getBoundingClientRect();
  const inView = page !== undefined && top >= page.top && top < page.top + page.height / 2;
  if (!inView) notice.scrollIntoView?.({ block: 'start' });
}

/** Resolves once the page shows what its queries last read, which they tell it after they settle. */
export async function pageShowsReads(): Promise<void> {
  await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  await tick();
}

/**
 * Lands on the notice, once the agent was read again: its top is in view and it has the focus. Without
 * one the focus goes to `otherwise`, and nothing scrolls. Once the person `acted` nothing scrolls
 * either, and a focus they moved stays where it is.
 */
export function landOnNotice(acted: AbortController, otherwise?: HTMLElement | null): void {
  const notice = document.querySelector<HTMLElement>('.ib-agent-setup');
  const theirs = acted.signal.aborted;
  // The focus moves below without the person, so nothing listens for it any more.
  acted.abort();
  if (notice !== null && !theirs) showNoticeTop(notice);
  if (theirs && document.activeElement !== document.body) return;
  (notice ?? otherwise)?.focus({ preventScroll: true });
}
