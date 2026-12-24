# What concurrent session calls do

The contract of `@lostgradient/credentials/sessions` when two calls overlap. Both stores give the same answers except where a cell names one. The last column gives a case in `src/fixtures/session-contract.ts` by key words of its name; a cell marked "issuer" is proven by the MCP issuer tests, which stage two writes.

## The rules that decide every cell

- A session is one record whose key never changes. `create` uses a new random id. `replace` writes only over the revision it follows. `remove` deletes by key. So a removed session cannot be written back.
- A renewal or proof that loses its conditional write reads again. Gone, or a different secret: the caller gets `null`. Same secret: a lookup returns the session with no cookie, and a proof tries again.
- A call that overlaps an ending may be answered from before it. Every call that starts after the ending resolved is refused.
- A failed read rejects. It never means signed in or signed out.

## Operations

| Code | Operation |
| --- | --- |
| S | `start` |
| L | `lookup`, `find` or `list` that writes nothing |
| R | `lookup` that renews |
| P | `proveAgain` |
| E1 | `end` or `signOut` |
| EO | `endOthers` |
| EA | `endAll` |
| G | purge: `sessions.purge()` for storage, the alarm for Durable Objects |
| AW | approval write: the grant is written inactive; a browser code is not yet sent, a device keeps wait |
| AS | second look: `stillSignedIn()`, then the activating write |
| AR | redemption: the code or device code is exchanged for tokens |

"Old" and "new" are the cookie before and after a proof. "Gone" means no record.

## Pairs

| Pair | Stored afterwards | Cookie that works | What the callers get | Proven by |
| --- | --- | --- | --- | --- |
| S, S | Two records | Both | Each its own session | lists the shared shape and marks the current one |
| S, L | New record | New | A list during the start may miss it | follows from S, S |
| S, R | Both | Both | No interaction: different keys | follows from S, S |
| S, P | Both | Both | No interaction | follows from S, S |
| S, E1 | New record; named one gone | New | No interaction: an id is not known until `start` resolves | follows from S, S |
| S, EO | New record, unless the ending listed it | Kept, maybe new | A start still writing may survive | ending all does not reach a session still being written |
| S, EA | New record, unless the ending listed it | Maybe new | Same | ending all does not reach a session still being written |
| S, G | New record | New | No interaction: a new session is not expired | a purge removes expired rows and keeps live ones |
| S, AW | Both | Both | No interaction | issuer |
| S, AS | Both | Both | No interaction | issuer |
| S, AR | Both | Both | No interaction | issuer |
| L, L | Unchanged | Current | Both the session | a started session is found by its cookie |
| L, R | Renewed | Current | Each the session, before or after renewal | a lookup renews after an hour and not before |
| L, P | New hash | New | The lookup may answer from before; `find` answers both times | holds the last sign-in and looks the session up again |
| L, E1 | Gone | None for it | A lookup already holding its answer is served; the next gets `null` | a lookup already holding its answer is served |
| L, EO | Others gone | Kept one | Same | a lookup already holding its answer is served |
| L, EA | Gone | None | Same | a lookup already holding its answer is served |
| L, G | Expired rows gone | Live ones | An expired session is `null` whether or not it is purged yet | a purge removes expired rows and keeps live ones |
| L, AW | Grant inactive | Current | No interaction | issuer |
| L, AS | As the second look leaves it | Current | No interaction: neither writes the session | issuer |
| L, AR | Tokens | Current | No interaction | issuer |
| R, R | One renewal | Current | Winner a cookie; loser the session and no cookie | a renewal that loses to another renewal |
| R, P | New hash | New only | Renewal first: proof reads again and succeeds. Proof first: the old lookup gets `null` | a renewal that loses to a proof; a proof that loses |
| R, E1 | Gone | None for it | Ending first: the lookup gets `null`. Renewal first: it is removed | during a renewal wins; held across a renewal |
| R, EO | Gone unless kept | Kept one | Same; the kept session renews as usual | during a renewal wins; held across a renewal |
| R, EA | Gone | None | Same | during a renewal wins; held across a renewal |
| R, G | Renewal won: record stays. Purge won: gone | Current, or none | Purge deletes only what it read, so a renewed row stays; a renewal that lost gets `null` | a purge keeps a session renewed after it was read |
| R, AW | Renewed, grant inactive | Current | No interaction | issuer |
| R, AS | Renewed, grant active | Current | No interaction: the second look ignores the revision | issuer |
| R, AR | Renewed, tokens | Current | No interaction | issuer |
| P, P | One new hash | The winner's | Winner a session and cookie; loser `null` | two proofs at once leave exactly one working cookie |
| P, E1 | Gone | None | Ending first: the proof gets `null`. Proof first: the ending removes it | during a proof; held across a proof |
| P, EO | Gone unless kept | Kept one | Same. A kept session is proven as usual | during a proof; held across a proof |
| P, EA | Gone | None | Same | during a proof; held across a proof |
| P, G | Proof first: stays. Purge first: gone | New, or none | As R, G | a purge keeps a session renewed after it was read |
| P, AW | New hash, grant inactive | New | The approval goes on: it is tied to the id | holds the last sign-in and looks the session up again |
| P, AS | New hash, grant active | New | A proven session is still signed in | holds the last sign-in and looks the session up again |
| P, AR | New hash, tokens | New | No interaction | issuer |
| E1, E1 | Gone | None | Both succeed; the listener may hear the id twice | two endings of one session both succeed |
| E1, EO | Gone, others gone | Kept, unless E1's | Both succeed | two endings of one session both succeed |
| E1, EA | Gone | None | Both succeed | two endings of one session both succeed |
| E1, G | Gone | None for it | Both succeed | two endings of one session both succeed |
| E1, AW | Grant inactive, then removed by the second look | None for it | The approval fails | issuer |
| E1, AS | Ended first: no grant. Looked first: grant active | None for it | Ended first: no approval, no token. Looked first: the approval stands | issuer |
| E1, AR | Tokens if activated | None for it | An activated code is redeemed; one not activated is not | issuer |
| EO, EO | Only a session both keep | That one, if any | Two calls keeping different sessions can end both | follows from the key rules |
| EO, EA | Gone | None | Both succeed | two endings of one session both succeed |
| EO, G | Kept one, unless expired | Kept one | Both succeed | a purge removes expired rows and keeps live ones |
| EO, AW | As E1, AW for an ended session | Kept one | An approval by the kept session goes on | issuer |
| EO, AS | As E1, AS for an ended session | Kept one | Same | issuer |
| EO, AR | As E1, AR | Kept one | Same | issuer |
| EA, EA | Gone | None | Both succeed | two endings of one session both succeed |
| EA, G | Gone | None | Both succeed | two endings of one session both succeed |
| EA, AW | As E1, AW | None | The approval fails | issuer |
| EA, AS | As E1, AS | None | Same as E1, AS | issuer |
| EA, AR | As E1, AR | None | Same as E1, AR | issuer |
| G, G | Expired gone | Live ones | Both succeed | follows from the key rules |
| G, AW | Grant inactive | Live ones | A purge removes only an expired session, which the second look refuses | issuer |
| G, AS | No grant if the session expired | Live ones | Expired counts as ended, purged or not | issuer |
| G, AR | Tokens if activated | Live ones | No interaction | issuer |
| AW, AW | Device: the later write names the grant. Browser: one | Current | Only the named grant activates; the other gets "unavailable" or `invalid_request` | issuer |
| AW, AS | Grant active only for the write the record still names | Current | A denial or later approval in between wins | issuer |
| AW, AR | Unchanged | Current | The device gets `authorization_pending`; the browser has no code yet | issuer |
| AS, AS | One activation | Current | As AW, AW | issuer |
| AS, AR | Before activation: unchanged. After: tokens | Current | `authorization_pending` before, tokens after | issuer |
| AR, AR | One set of tokens | Current | The second gets `invalid_grant`, as today | existing issuer tests |

## A write that lands but reports failure

| Write | What happens |
| --- | --- |
| S | Read back. Landed: the cookie is returned. Not landed, or the read fails: rejects. An unread record that landed has no holder and expires. |
| R | Read back. Landed: the cookie is sent. Otherwise the session already read is served without one, and the failure is reported. |
| P | Read back. New hash: succeeds with the new cookie. Old hash: rejects, and the old cookie works. Read fails: rejects; if the write landed the old cookie is refused and the new one was never sent, so the person signs in again. There is never a moment when both work. |
| E1, EO, EA | Read back. Gone: succeeds. Still there: rejects. Read fails: rejects, and the listener is told anyway, because closing a live connection too often is safe. Ending again is safe. |
| G | Rejects for storage; the next purge finishes. The alarm retries in a Durable Object. |
| AW | The request fails. The grant is inactive and no code was sent. A device keeps waiting and can be approved again. |
| Activation (in AS) | Read back. Activated: succeeds. Otherwise the request fails and nothing is redeemable. |

A write reported as failed that lands after the read back has the same result as "read fails" above: at worst the person signs in again.

## A store read that fails

`lookup`, `find`, `list`, `issuerSession`, `stillSignedIn` and every ending reject, and `proveAgain` rejects. Nothing is written. The second look rejecting means the approval is not activated: the grant is removed where possible and the request fails. The case is "every call rejects and nothing changes".

## Approval, as the issuer will store it

No new field and no new status value. The approval write stores the grant with `active: false`, which nothing lists or redeems, and for a device stores `grantId` on a record that stays `pending`, so a poll, from this release or the one before, answers `authorization_pending`. The activating write sets the grant active and the device record approved in one batch, only while the record still names that grant. When the session has ended, the grant and code are removed and the device record's `grantId` cleared. A crash between the two writes leaves an inactive grant that nothing can use.

A browser approval consumes its consent form in the first write, so after any failure the person starts the authorization again.
