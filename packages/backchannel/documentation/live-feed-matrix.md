# Live feed event matrix

The contract is the [Live feed section](../README.md#live-feed-over-hibernating-websockets) of the README. A "turn" is a run of JavaScript with no `await`: nothing else in the object can run inside it.

Every send is one turn that reads the socket's position and the log, sends, and stores the new position. The awaits (durability, restoring a session, dispatching again) come before it, and the turn reads the socket's state afresh.

## Events

| Event | Client sees | Stored | Sent |
| --- | --- | --- | --- |
| Write commits | The event once, in sequence order. | Row and new `head`, with the application's write; then each socket's `after`. | After `ctx.storage.sync()`, to each matching socket. |
| Write rolls back | Nothing. | No row, `head` unchanged, pruning undone. | Nothing. A later `publish` finds nothing. |
| Object evicted before the commit | Its socket stays open or reconnects; no event. | Nothing. | Nothing. |
| Object evicted after the commit, before the send | The event, at the next wake. | Row. `after` still behind it. | By the next wake of any kind, which publishes to every socket, or to the client when it resumes. See the limit below. |
| Socket drops during replay | The events it received, then the rest after it reconnects. | The dropped socket's attachment goes with it. | The new subscription reads past the client's own cursor. |
| New event during replay | The replay, then the event, once. | Row. | A replay is one turn, so the append lands before it (included) or after it (sent by its own `publish`). |
| Cursor exactly at `prunedThrough` | Every retained event. No reload. | `after` at the cursor, then `head`. | The retained events, then replay-complete. |
| Cursor exactly at `head` | Nothing until the next event. No reload. | `after` at the cursor. | Replay-complete. |
| Cursor older than the log | One reload, then live events. | `after` = `head`. | Reload with `head`, then replay-complete. |
| Cursor above `head` | The same as older than the log. | `after` = `head`. | The same. |
| Cursor malformed | An invalid-parameters error. | Nothing. | The error only. |
| Pruning during replay | The replay as read. A socket left behind the new `prunedThrough` gets one reload. | Marks move in the append or read that prunes. | Pruning cannot enter the replay turn. The next send compares `after` with `prunedThrough`. |
| Two tabs | Each gets every event from its own cursor. | One attachment each. | Each socket separately; one tab's failure leaves the other. |
| Socket closed by tag during replay | What the turn already sent, then the close. Nothing after. | The attachment goes with the socket. | The turn checks that the socket is open, after its awaits. |
| Deploy restarts the object, attachment readable | No interruption when the object hibernated before the new code; a forced update disconnects and the client resumes. | Attachment kept, or lost with the socket. | From `after`, or from the client's cursor. |
| Deploy restarts the object, attachment unreadable | A `1012` close, then a resume from its cursor. | Nothing changes in the log. | The close only. A rollback to older code is the same case. |
| Subscription does not fit the attachment | An error on that subscribe; others continue. | The previous attachment. | The error only. |
| Session revoked while the object slept | A `1008` close. | Nothing changes in the log. | No event is sent before the session is restored. |

## Limits

An object lost between a commit and its `publish` sends that event only when something wakes it again. Pings do not: the runtime answers them. A forced reset disconnects the sockets, so the client resumes at once; whether every other kind of reset does is not documented.

## Tests

| Rows | Test |
| --- | --- |
| Commit, rollback | `src/sqlite-replay-live-backend.test.ts`; in workerd: stage two |
| Edge, older, above the head, row and age pruning | `src/sqlite-replay-live-backend.test.ts` |
| Malformed cursor | Stage two, the socket in workerd |
| Unreadable attachment, oversize attachment | `src/hibernating-websocket.test.ts`; in workerd: stage two |
| Reload on each transport | `src/handler/live-feed-reload.test.ts`, `src/client/sse-subscription-transport.test.ts`, `backchannel-svelte/src/subscription.test.ts` |
| Nothing sent before `sync` settles | Stage two, a fast test with a `sync` that the test releases; workerd cannot show it |
| Eviction, socket drop, new event, pruning during replay, two tabs, close by tag, deploy, revoked session | Stage two, workerd |

## What was checked

Read in Cloudflare's documentation on 2026-12-23:

- [Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/): attachments survive hibernation, are lost when either side closes, and hold at most 16,384 bytes; protocol pings do not wake the object; a forced code update disconnects sockets, and a socket that hibernated first stays connected to the new code.
- [Durable Object State](https://developers.cloudflare.com/durable-objects/api/state/): `setWebSocketAutoResponse` answers without waking, up to 2,048 characters each way; tag limits; `getWebSockets` may return a socket that is closing.
- [Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/): hibernation after about 10 idle seconds with no timer, `waitUntil`, outbound connection or request in progress.
- [SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/): `transactionSync` rolls back on a throw; `sync` settles when pending writes are on disk.
- [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/): the output gate is described for responses and `fetch`, not for `WebSocket.send`, so this design calls `sync` and does not rely on the gate.

Inferred and not shown: that `sync` covers writes made with `sql.exec`, which the SQLite page does not say in those words.

Run in workerd locally: `serializeAttachment` over the limit throws, and the previous attachment stays.
