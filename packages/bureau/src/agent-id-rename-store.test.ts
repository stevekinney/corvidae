import { describe, expect, it } from 'bun:test';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { createAgentIdRenameStore } from './agent-id-rename-store.ts';

const HASH = 'a'.repeat(64);

describe('the saved-agent identifier rename fence', () => {
  it('reserves both identifiers once and survives a fresh registry', async () => {
    const storage = textValueStore(new MemoryStorage());
    const first = createAgentIdRenameStore(storage);
    const reserved = await first.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });
    const second = createAgentIdRenameStore(storage);

    expect(await second.get('old-id')).toEqual(reserved);
    expect(await second.get('new-id')).toEqual(reserved);
    expect(
      await rejectionOf(second.reserve({ from: 'other', to: 'new-id', sourceHash: HASH })),
    ).toMatchObject({ message: expect.stringContaining('already reserves') });
    expect(await storage.get('bureau-agent-id-rename:v1:new-id')).toContain('"to":"new-id"');
  });

  it('advances and clears only the exact durable intent', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const prepared = await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });
    const published = await store.advance(prepared, 'target-published');

    expect(await store.clear(prepared)).toBe(false);
    expect(await store.clear(published)).toBe(true);
    expect(await store.get('old-id')).toBeUndefined();
  });

  it('keeps completion separate while releasing the active two-name reservation', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const prepared = await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });
    const cutover = await store.advance(prepared, 'cutover');

    expect(await store.complete(cutover)).toBe(true);
    expect(await store.get('old-id')).toBeUndefined();
    expect(await store.completed('old-id', 'new-id')).toEqual(cutover);
  });

  it('does not name a renamer for a change with another edited target', async () => {
    const storage = textValueStore(new MemoryStorage());
    const store = createAgentIdRenameStore(storage);
    const intent = { from: 'old-id', to: 'new-id', sourceHash: HASH };
    const unedited = await store.reserve(intent, { by: 'person', principal: 'api-key:bob' });
    expect(await store.renamer(unedited)).toEqual({ by: 'person', principal: 'api-key:bob' });
    // A release that predates the record ends the journal and makes another, leaving the record.
    const target = { hash: 'b'.repeat(64), inputHash: HASH, text: '', referenceDocuments: [] };
    expect(await store.renamer({ ...unedited, target })).toBeUndefined();
  });

  it('makes a rename lose when an already-admitted source write has not reached its CAS', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const write = { agentName: 'old-id', scheduleId: 'source-write-1' };

    await store.beginSourceWrite(write);
    expect(
      await rejectionOf(store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH })),
    ).toMatchObject({
      name: 'AgentIdRenameScheduleWriteConflict',
      message: 'A schedule is registering agent "old-id".',
    });
    expect(await store.finishSourceWrite(write)).toBe(true);
    expect(await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH })).toMatchObject({
      phase: 'prepared',
    });
  });

  it('makes a rename lose when its target has an admitted schedule write', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const write = { agentName: 'new-id', scheduleId: 'schedule-1' };

    await store.beginScheduleWrite(write);
    expect(
      await rejectionOf(store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH })),
    ).toMatchObject({ name: 'AgentIdRenameScheduleWriteConflict' });
    expect(await store.finishScheduleWrite(write)).toBe(true);
  });

  it('keeps an engine schedule locator after its admitted write finishes', async () => {
    const storage = textValueStore(new MemoryStorage());
    const first = createAgentIdRenameStore(storage);
    const write = { agentName: 'old-id', scheduleId: 'engine:schedule' };
    await first.beginScheduleWrite(write);
    await first.addScheduleMember(write.agentName, write.scheduleId);
    expect(await first.listScheduleMembers('old-id')).toEqual(['engine:schedule']);
    expect(await first.finishScheduleWrite(write)).toBe(true);
    const restarted = createAgentIdRenameStore(storage);
    expect(await restarted.listScheduleMembers('old-id')).toEqual(['engine:schedule']);
    expect(await restarted.listScheduleMembers('other')).toEqual([]);
  });

  it('makes a schedule registration lose after a rename reserves its identifier', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });

    expect(
      await rejectionOf(
        store.beginScheduleWrite({ agentName: 'old-id', scheduleId: 'schedule-1' }),
      ),
    ).toMatchObject({ message: expect.stringContaining('identifier change reserves') });
  });

  it('reclaims an admission only after an exclusive owner restart', async () => {
    const storage = textValueStore(new MemoryStorage());
    const first = createAgentIdRenameStore(storage);
    await first.beginSourceWrite({ agentName: 'old-id', scheduleId: 'crashed-write' });

    const restarted = createAgentIdRenameStore(storage);
    await restarted.recoverAfterExclusiveOwnerRestart();

    expect(
      await restarted.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH }),
    ).toMatchObject({ phase: 'prepared' });
  });
});
