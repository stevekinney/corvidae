/** Set of active SSE stream controllers. */
export const sseClients = new Set<ReadableStreamDefaultController<string>>();

let liveReloadAdvertised = false;
let refreshError: string | null = null;
let liveRevision = 0;

/** The revision advances only when a changed view has been published. */
export function getLiveRevision(): number {
  return liveRevision;
}

/** A superseded document keeps the revision it had before the new graph was published. */
export function createDocumentRevision() {
  let retired: number | undefined;
  return {
    read: () => retired ?? getLiveRevision(),
    retire: () => {
      retired ??= getLiveRevision();
    },
  };
}

/**
 * Whether the server is watching its sources, and so has a `/events` stream worth
 * subscribing to. Only a running dev server turns this on (`startServer`); the
 * static export renders pages through `handleRequest` without one, so the pages it
 * writes never ask a static host for a stream it cannot serve.
 */
export function advertiseLiveReload(advertised: boolean): void {
  liveReloadAdvertised = advertised;
}

/** Whether pages rendered now should carry a pointer to the live-reload stream. */
export function isLiveReloadAdvertised(): boolean {
  return liveReloadAdvertised;
}

/**
 * Send a named SSE event to every connected client.
 *
 * - `reload` (default) → shell SPA reloads only the iframe, preserving any
 *   in-shell state (sidebar scroll, future top-bar state). Used when
 *   preview-source files change.
 * - `shell-reload` → shell SPA performs a full `location.reload()` because
 *   the shell bundle itself changed. Used when files under `shell-app/` or
 *   `render-shell.ts` change.
 */
export function triggerReload(eventType: 'reload' | 'shell-reload' = 'reload'): void {
  liveRevision += 1;
  refreshError = null;
  const message = `event: ${eventType}\ndata: {}\n\n`;
  const dead: ReadableStreamDefaultController<string>[] = [];
  for (const controller of sseClients) {
    try {
      controller.enqueue(message);
    } catch {
      // Client already closed — collect for removal after iteration.
      dead.push(controller);
    }
  }
  for (const controller of dead) {
    sseClients.delete(controller);
  }
}

/** Keep the previous view visible and report why it could not be refreshed. */
export function reportRefreshError(error: unknown): void {
  refreshError = error instanceof Error ? error.message : String(error);
  const message = `event: refresh-error\ndata: ${JSON.stringify(refreshError)}\n\n`;
  for (const controller of sseClients) {
    try {
      controller.enqueue(message);
    } catch {
      sseClients.delete(controller);
    }
  }
}

/** GET /events — Server-Sent Events stream for live reload. */
export function handleEventsRoute(url?: URL): Response {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const stream = new ReadableStream<string>({
    start(c) {
      controller = c;
      sseClients.add(c);
      // Send an initial comment to establish the connection.
      c.enqueue(': connected\n\n');
      const revision = url?.searchParams.get('revision');
      if (
        revision !== null &&
        revision !== undefined &&
        /^(?:0|[1-9]\d*)$/.test(revision) &&
        Number.isSafeInteger(Number(revision)) &&
        Number(revision) !== liveRevision
      )
        c.enqueue('event: reload\ndata: {}\n\n');
      if (refreshError !== null)
        c.enqueue(`event: refresh-error\ndata: ${JSON.stringify(refreshError)}\n\n`);
    },
    cancel() {
      if (controller) sseClients.delete(controller);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
