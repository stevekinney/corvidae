import { expect, test } from 'bun:test';
import type { DocumentServices } from './native-document-data.ts';
import { createNativeDocuments } from './native-documents.ts';
import {
  advertiseLiveReload,
  createDocumentRevision,
  handleEventsRoute,
  triggerReload,
} from './sse-broadcast.ts';
import { useSyntheticSources } from './synthetic-component-sources.test-support.ts';

test('a request using a superseded graph advertises its old revision', async () => {
  const { restore } = await useSyntheticSources();
  advertiseLiveReload(true);
  const documents = createNativeDocuments(
    {
      endpoints: {} as DocumentServices['endpoints'],
      renderFixture: async () => new Response('fixture'),
      loadComponent: async (_url, componentName) => ({
        componentName,
        documentation: null,
        examples: [],
        sidebarComponents: [],
        sidebarCategories: [],
        stylesheets: [],
        liveReload: true,
        snapshot: false,
        preview: false,
      }),
    },
    false,
    () => ['http://localhost:5555'],
  );
  try {
    const selected = await documents.get();
    const originalRevision = createDocumentRevision().read();
    const candidate = await documents.stage();
    await candidate.publish();
    triggerReload();
    const response = await selected.fetch(new Request('http://localhost:5555/page/alpha'));
    const html = await response.text();
    expect(html).toContain(`name="cinder-live-revision" content="${originalRevision}"`);
    const stream = handleEventsRoute(
      new URL(`http://localhost/events?revision=${originalRevision}`),
    );
    const reader = stream.body!.getReader();
    try {
      await reader.read();
      const reload = await reader.read();
      const value =
        reload.value instanceof Uint8Array
          ? new TextDecoder().decode(reload.value)
          : String(reload.value);
      expect(value).toContain('event: reload');
    } finally {
      await reader.cancel();
    }
  } finally {
    await documents.dispose();
    advertiseLiveReload(false);
    restore();
  }
});
