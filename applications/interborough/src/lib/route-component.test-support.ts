/**
 * What the route component tests share: a Bureau that answers each JSON-RPC operation from a
 * table, and a happy-dom window with a real origin to navigate in.
 */
import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Window } from 'happy-dom';

import { StubFault } from './bureau-stub.test-support.ts';
import { installFetchImplementation } from './live-source/fetch.test-support.ts';
import { router } from './router.svelte.ts';

export const CONTEXT = {
  id: 'session-1',
  owner: 'anonymous:local',
  agentName: 'assistant',
  title: 'Plan the week',
  lastMessagePreview: 'Sounds good.',
  parentContextId: null,
  forkedFromMessageId: null,
  model: null,
  effort: null,
  permissionMode: 'on-changes',
  configVersion: 0,
  messageCount: 2,
  createdAt: '2026-10-19T08:00:00.000Z',
  updatedAt: '2026-10-19T09:00:00.000Z',
  activity: 'idle',
};

export const AGENT = {
  name: 'assistant',
  displayName: 'Assistant',
  description: 'Answers every message.',
  definitionRevision: 3,
  kind: 'code',
  a2a: false,
};

export type Call = { method: string; params: Record<string, unknown> };

/** Answers each Bureau operation by name, records the calls, and says no to anything else. */
export function bureau(
  answers: Record<string, (params: Record<string, unknown>) => unknown>,
  other: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined = () =>
    undefined,
): { calls: Call[]; restore: () => void } {
  const calls: Call[] = [];
  const restore = installFetchImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const own = other(url, init);
    if (own !== undefined) return own;
    const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    const method = typeof body === 'object' && body !== null ? Reflect.get(body, 'method') : '';
    const params: unknown =
      typeof body === 'object' && body !== null ? Reflect.get(body, 'params') : {};
    const record: Record<string, unknown> =
      typeof params === 'object' && params !== null
        ? Object.fromEntries(Object.entries(params))
        : {};
    calls.push({ method: String(method), params: record });
    const answer = answers[String(method)];
    if (answer === undefined)
      return Response.json({ error: `unexpected ${String(method)}` }, { status: 500 });
    try {
      // A handler may hold its answer, as a Bureau that has not answered yet does.
      return Response.json({ jsonrpc: '2.0', id: method, result: await answer(record) });
    } catch (error) {
      // A handler may fail as the Bureau does: a wire fault code, its status and its payload.
      if (!(error instanceof StubFault)) throw error;
      return Response.json({
        jsonrpc: '2.0',
        id: method,
        error: {
          code: -32000,
          message: error.message,
          data: { ...error.data, weftCode: error.weftCode, httpStatus: error.httpStatus },
        },
      });
    }
  });
  return { calls, restore };
}

/**
 * The open chat's composer, the editable element of its rich text editor, once the first read of
 * its thread has settled and the editor has loaded, for a test that sends (type into it with
 * `@lostgradient/testing/content-editable`):
 * until then the transcript is drawn loading and Send waits for it (COR-2327 B3), so an Enter
 * sends nothing. It waits through `waitUntil`, whose turns are not faked, so a test under fake
 * timers can use it as well as one on the real clock.
 */
export async function loadedComposer(container: ParentNode): Promise<HTMLElement> {
  const ready = (): HTMLElement | null =>
    container.querySelector('[data-chat-availability="loading"]') === null
      ? container.querySelector<HTMLElement>('.chat-input-editor[data-ready] .ProseMirror')
      : null;
  await waitUntil(() => ready() !== null, {
    message: 'the chat to be read, with its composer on screen',
  });
  return ready()!;
}

/**
 * The chat composer's editable element once its rich text editor has loaded, or `null` before
 * then. The composer loads its editor after it mounts, so a test waits for this, not the form.
 */
export function composerEditorOf(container: ParentNode): HTMLElement | null {
  return container.querySelector<HTMLElement>('.chat-input-editor[data-ready] .ProseMirror');
}

/** The composer's editor, waiting until it has loaded. */
export async function composerEditor(container: ParentNode): Promise<HTMLElement> {
  await waitUntil(() => composerEditorOf(container) !== null, {
    message: 'the composer’s editor to load',
  });
  return composerEditorOf(container)!;
}

/**
 * The text in the composer, its blocks joined by a blank line, or `undefined` before its editor
 * has loaded: what a person reads in the box, where a textarea's `value` was read before.
 */
export function composerTextOf(container: ParentNode): string | undefined {
  const editor = composerEditorOf(container);
  if (editor === null) return undefined;
  return [...editor.children].map((block) => block.textContent ?? '').join('\n\n');
}

/** The composer's placeholder, which it shows as `aria-placeholder` on its editor. */
export function composerPlaceholderOf(container: ParentNode): string | null | undefined {
  return composerEditorOf(container)?.getAttribute('aria-placeholder');
}

/** Replaces what the composer holds with `text`, typed into its editor once it has loaded. */
export async function typeInComposer(container: ParentNode, text: string): Promise<HTMLElement> {
  const editor = await composerEditor(container);
  await replaceTextIn(editor, text);
  return editor;
}

/** Gives happy-dom's `about:blank` window a real origin, so `pushState` takes effect, at `path`. */
export function landAt(path: string): void {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  router.navigate(path, { replace: true });
}
