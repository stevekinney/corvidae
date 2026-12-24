# Live feed event matrix

The contract is the [Live feed section](../README.md#live-feed-over-hibernating-websockets) of the README. A "turn" is a run of JavaScript with no `await`: nothing else in the object can run inside it.

Every send is one turn that reads the socket's position and the log, sends, and stores the new position. The awaits (durability, restoring a session, dispatching again) come before it, and the turn reads the socket's state afresh.

## Events

| Event | Client sees | Stored | Sent |
| --- | --- | --- | --- |
| Write commits | The event once, in sequence order. | Row and new `head`, with the application's write; then each socket's `after`. | After `ctx.storage.sync()`, to each matching socket. |
| Write rolls back | Nothing. | No row, `head` unchanged, pruning undone. | Nothing. A later `publish` finds nothing. |
| Object evicted before the commit | Its socket stays open or reconnects; no event. | Nothing. | Nothing. |
| Object shut down after the commit, before the send | A closed socket, then the event after it reconnects. | Row. | To the new subscription, past the client's cursor. |
| Handler throws after the commit, before `publish` | Nothing until the next `publish`. See the limit below. | Row. `after` still behind it. | By the next `publish`, or by the replay of a new subscription. |
| Socket drops during replay | The events it received, then the rest after it reconnects. | The dropped socket's attachment goes with it. | The new subscription reads past the client's own cursor. |
| New event during replay | The replay, then the event, once. | Row. | A replay is one turn, so the append lands before it (included) or after it (sent by its own `publish`). |
| Cursor exactly at `prunedThrough` | Every retained event. No reload. | `after` at the cursor, then `head`. | The retained events, then replay-complete. |
| Cursor exactly at `head` | Nothing until the next event. No reload. | `after` at the cursor. | Replay-complete. |
| Cursor older than the log | One reload, then live events. | `after` = `head`. | Reload with `head`, then replay-complete. |
| Cursor above `head` | The same as older than the log. | `after` = `head`. | The same. |
| Cursor malformed | An invalid-parameters error. | Nothing. | The error only. |
| Pruning during replay | The replay as read. A socket left behind the new `prunedThrough` gets one reload. | Marks move in the append or read that prunes. | Pruning cannot enter the replay turn. The next send compares `after` with `prunedThrough`. |
| Two tabs | Each gets every event from its own cursor. | One attachment each. | Each socket separately; one tab's failure leaves the other. |
| Socket closed by tag during replay | Frames already queued, then the close. Nothing after. | The attachment goes with the socket. | The turn checks that the socket is open, after its awaits. |
| Frame in flight after the close | No reply. | Nothing. | Nothing: the command does not run. |
| Session expires while traffic keeps the object awake | A `1008` close at the next publish or frame. | Nothing changes in the log. | Nothing after the session is found ended. |
| Subscription denied on a later publish | `terminated` with the fault; the others continue. | The attachment without it. | Its end only. |
| Deploy restarts the object, attachment readable | No interruption when the object hibernated before the new code; a forced update disconnects and the client resumes. | Attachment kept, or lost with the socket. | From `after`, or from the client's cursor. |
| Deploy restarts the object, attachment unreadable | A `1012` close, then a resume from its cursor. | Nothing changes in the log. | The close only. A rollback to older code is the same case. |
| Subscription does not fit the attachment | An error on that subscribe; others continue. | The previous attachment. | The error only. |
| Session revoked while the object slept | A `1008` close. | Nothing changes in the log. | No event is sent before the session is restored. |
| Subscription ended by `Unavailable`, `Timeout` or `RateLimited` | Nothing: the client subscribes again from its cursor, waiting longer each time until an event gets through or an attempt lasts a minute. A socket closed just after it acknowledges, and a fallback that ends after its replay, wait the same way. | The attachment without it. | `terminated` with the fault. |
| New subscriber after every row has aged out | No reload, then live events. | Rows pruned; `after` = `head`. | Replay-complete with `head`. |
| `eventSchema` transforms, defaults or strips | The parsed event, as over Server-Sent Events. A throw ends the subscription. | The envelope as appended. | The parsed event. |
| The socket cannot be constructed | The fallback's events, then the socket is tried again. | Nothing. | Nothing over the socket. |

## Limits

A handler that throws between its commit and `publish` leaves the object awake with a row nobody was sent. Pings do not wake a sleeping object: the runtime answers them. The next `publish` or new subscription sends it, so an application that must not wait calls `publish` from its alarm.

A Server-Sent Events response authorizes its session once, when it opens. A session revoked afterwards keeps receiving over that response until it ends, at most 15 minutes.

## Tests

| Rows | Test |
| --- | --- |
| Commit, rollback, throw before publish, eviction, idle socket, close by tag, oversize attachment | `src/live-feed.integration.test.ts`, in workerd |
| Edge, older, above the head, row and age pruning | `src/sqlite-replay-live-backend.test.ts` |
| Nothing sent before `sync` settles, revoked and expired sessions, frames after a close, denied subscription, unreadable attachment | `src/hibernating-websocket.test.ts`; workerd cannot hold a `sync` back |
| Drops, refused sockets and resumption across both transports | `src/live-feed-resume.test.ts`, seed 3438 |
| Reconnection, backoff, fallback | `src/client/websocket-subscription-transport.test.ts` |
| Reload and replay-complete on each transport | `src/handler/live-feed-reload.test.ts`, `src/client/sse-subscription-transport.test.ts`, `backchannel-svelte/src/subscription.test.ts` |

No test drives a deploy, or two tabs, or pruning in the middle of a replay: each replay is one synchronous turn.

## What was checked

Read in Cloudflare's documentation on 2026-12-23:

- [Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/): attachments survive hibernation, are lost when either side closes, and hold at most 16,384 bytes; protocol pings do not wake the object; a forced code update disconnects sockets, and a socket that hibernated first stays connected to the new code.
- [Durable Object State](https://developers.cloudflare.com/durable-objects/api/state/): `setWebSocketAutoResponse` answers without waking, up to 2,048 characters each way; tag limits; `getWebSockets` may return a socket that is closing.
- [Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/): hibernation after about 10 idle seconds with no timer, `waitUntil`, outbound connection or request in progress.
- [SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/): `transactionSync` rolls back on a throw; `sync` settles when pending writes are on disk.
- [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/): the output gate is described for responses and `fetch`, not for `WebSocket.send`, so this design calls `sync` and does not rely on the gate.

Inferred and not shown: that `sync` covers writes made with `sql.exec`, which the SQLite page does not say in those words.

Run in workerd: `serializeAttachment` over the limit throws and the previous attachment stays; a subscription survives an eviction; a ping is answered without constructing the object.
