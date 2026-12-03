/**
 * Turn a document the Worker rendered into one the hot-updating browser bundle starts: its
 * stylesheets come from that bundle, and its start script is replaced by the bundle's own.
 */
import { eventsPath, revisionName } from "./client-files.ts";

/** The tags Bun's development server puts in the shell document. */
export type ShellTags = { links: string; scripts: string };

/** How far a session has come: every applied source change, and the last that could change data. */
export type Revision = { build: number; data: number; error?: string };

export function readShellTags(html: string): ShellTags | undefined {
  const links = (html.match(/<link\b[^>]*>/g) ?? []).join("");
  const scripts = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? [])
    // Asynchronous, as the production start script is, so streamed data does not delay hydration.
    .map((script) => script.replace("<script", "<script async"))
    .join("");
  return scripts.includes('type="module"') ? { links, scripts } : undefined;
}

// A document without client code can only be reloaded.
const reloadScript = (build: number) =>
  `<script>new EventSource("${eventsPath}").onmessage = (message) => { const state = JSON.parse(message.data); if (!state.error && state.build !== ${build}) location.reload(); };</script>`;

export function rewriteDocument(
  response: Response,
  tags: ShellTags,
  revision: Revision,
): Response {
  let hydrates = false;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  return new HTMLRewriter()
    .on("head", {
      element(head) {
        head.append(
          `<meta name="${revisionName}" content="${revision.data}">${tags.links}`,
          { html: true },
        );
      },
    })
    .on("script[data-velveteen-start]", {
      element(script) {
        hydrates = true;
        script.replace(tags.scripts, { html: true });
      },
    })
    .on("body", {
      element(body) {
        body.onEndTag((end) => {
          if (!hydrates)
            end.before(reloadScript(revision.build), { html: true });
        });
      },
    })
    .transform(
      new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    );
}

/** What a document request gets while the application does not build. */
export function failureDocument(revision: Revision): Response {
  const message = (revision.error ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Build failed</title></head><body><h1>Build failed</h1><pre>${message}</pre><script>new EventSource("${eventsPath}").onmessage = (message) => { if (!JSON.parse(message.data).error) location.reload(); };</script></body></html>`,
    {
      status: 500,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
