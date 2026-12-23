import { expect, test } from 'bun:test';
import { createDocumentRevision, handleEventsRoute, triggerReload } from './sse-broadcast.ts';

const text = (value: unknown) =>
  value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);

test('a late subscriber reloads if a publication happened after its document was rendered', async () => {
  const before = createDocumentRevision().read();
  triggerReload();
  const response = handleEventsRoute(new URL(`https://example.test/events?revision=${before}`));
  const reader = response.body!.getReader();
  try {
    const handshake = await reader.read();
    const reload = await reader.read();
    expect(text(handshake.value)).toContain(': connected');
    expect(text(reload.value)).toContain('event: reload');
  } finally {
    await reader.cancel();
  }
});

test('a current subscriber waits for the next publication', async () => {
  const response = handleEventsRoute(
    new URL(`https://example.test/events?revision=${createDocumentRevision().read()}`),
  );
  const reader = response.body!.getReader();
  try {
    const handshake = await reader.read();
    expect(text(handshake.value)).toContain(': connected');
    triggerReload('shell-reload');
    const reload = await reader.read();
    expect(text(reload.value)).toContain('event: shell-reload');
  } finally {
    await reader.cancel();
  }
});

test('a superseded document retains its old revision when its load starts late', async () => {
  const selected = createDocumentRevision();
  const renderedRevision = selected.read();
  selected.retire();
  triggerReload();
  expect(selected.read()).toBe(renderedRevision);
  const response = handleEventsRoute(
    new URL(`https://example.test/events?revision=${selected.read()}`),
  );
  const reader = response.body!.getReader();
  try {
    await reader.read();
    const reload = await reader.read();
    expect(text(reload.value)).toContain('event: reload');
  } finally {
    await reader.cancel();
  }
});
