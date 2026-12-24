# What concurrent session calls do

The contract of `@lostgradient/credentials/sessions` when two calls overlap. Both stores give the same answers except where a cell names one.

The last column names the case that proves a pair, or says why there is nothing to prove. Cases are in `src/fixtures/session-contract.test-support.ts` unless marked "approval" (`src/fixtures/approval-contract.test-support.ts`), "issuer" (`packages/mcp/src/oauth/issuer.test.ts`) or "store" (`packages/mcp/src/oauth-store.test.ts`). "Reason" means the two calls share no record that either writes.

## The rules that decide every cell

- A session is one record whose key never changes. `create` uses a new random id. `replace` writes only over the revision it follows. `remove` deletes by key. So a removed session cannot be written back.
- A renewal or proof that loses its conditional write reads again. Gone, or a different secret: the caller gets `null`. Same secret: a lookup returns the session with no cookie, and a proof tries again.
- A call that overlaps an ending may be answered from before it. Every call that starts after the ending resolved is refused.
- A failed read rejects. It never means signed in or signed out.
- An approval writes OAuth records only, never a session.

## Operations

| Code | Operation |
| --- | --- |
| S | `start` |
| L | `lookup` or `list` that writes nothing |
| R | `lookup` that renews |
| P | `proveAgain` |
| E1 | `end` or `signOut` |
| EO | `endOthers` |
| EA | `endAll` |
| G | purge: `sessions.purge()` for storage, the alarm for Durable Objects |
| AW | approval write: the grant is written inactive; a browser code is not yet sent, a device keeps waiting |
| AS | second look: `stillSignedIn()`, then the activating write |
| AR | redemption: the code or device code is exchanged for tokens |

"Old" and "new" are the cookie before and after a proof. "Gone" means no record.

## Pairs

| Pair | Stored afterwards | Cookie that works | What the callers get | Proven by |
| --- | --- | --- | --- | --- |
| S, S | Two records | Both | Each its own session | two starts at once both work |
| S, L | New record | New | A list during the start may miss it | a start in progress is untouched |
| S, R | Both | Both | No interaction: different keys | a start in progress is untouched |
| S, P | Both | Both | No interaction | a start in progress is untouched |
| S, E1 | New record; named one gone | New | No interaction: an id is not known until `start` resolves | a start in progress is untouched |
| S, EO | New record, unless the ending listed it | Kept, maybe new | A start still writing may survive | ending the others does not reach a session still being written |
| S, EA | New record, unless the ending listed it | Maybe new | Same | ending all does not reach a session still being written |
| S, G | New record | New | No interaction: a new session is not expired | a purge during a start leaves the new session |
| S, AW | Both | Both | No interaction | reason |
| S, AS | Both | Both | No interaction | approval: goes on through a new session, a renewal and a proof |
| S, AR | Both | Both | No interaction | reason |
| L, L | Unchanged | Current | Both the session | reason: neither writes |
| L, R | Renewed | Current | Each the session, before or after renewal | reason: a renewal keeps the id and secret, so a read either side finds the same session |
| L, P | New hash | New | The lookup may answer from before | a lookup holding its answer across proveAgain |
| L, E1 | Gone | None for it | A lookup already holding its answer is served; the next gets `null` | a lookup holding its answer across end |
| L, EO | Others gone | Kept one | Same | a lookup holding its answer across endOthers |
| L, EA | Gone | None | Same | a lookup holding its answer across endAll |
| L, G | Expired rows gone | Live ones | An expired session is `null` whether or not it is purged yet | a lookup holding its answer across purge |
| L, AW | Grant inactive | Current | No interaction | reason |
| L, AS | As the second look leaves it | Current | No interaction: neither writes the session | reason |
| L, AR | Tokens | Current | No interaction | reason |
| R, R | One renewal | Current | Winner a cookie; loser the session and no cookie | a renewal that loses to another renewal |
| R, P | New hash | New only | Renewal first: proof reads again and succeeds. Proof first: the old lookup gets `null` | a renewal that loses to a proof; a proof that loses to a renewal |
| R, E1 | Gone | None for it | Ending first: the lookup gets `null`. Renewal first: it is removed | end during a renewal wins; end held across a renewal |
| R, EO | Gone unless kept | Kept one | Same; the kept session renews as usual | endOthers during a renewal wins; endOthers held across a renewal |
| R, EA | Gone | None | Same | endAll during a renewal wins; endAll held across a renewal |
| R, G | Renewal won: record stays. Purge won: gone | Current, or none | Purge deletes only what it read, so a renewed row stays; a renewal that lost gets `null` | a purge keeps a session renewed after it was read (storage; an object runs one call at a time) |
| R, AW | Renewed, grant inactive | Current | No interaction | reason |
| R, AS | Renewed, grant active | Current | No interaction: the second look ignores the revision | approval: goes on through a new session, a renewal and a proof |
| R, AR | Renewed, tokens | Current | No interaction | reason |
| P, P | One new hash | The winner's | Winner a session and cookie; loser `null` | two proofs at once leave exactly one working cookie |
| P, E1 | Gone | None | Ending first: the proof gets `null`. Proof first: the ending removes it | end during a proof; end held across a proof |
| P, EO | Gone unless kept | Kept one | Same. A kept session is proven as usual | endOthers during a proof; endOthers held across a proof |
| P, EA | Gone | None | Same | endAll during a proof; endAll held across a proof |
| P, G | Proof first: stays. Purge first: gone | New, or none | As R, G | a proof overtaken by a purge of its expired session gets null |
| P, AW | New hash, grant inactive | New | The approval goes on: it is tied to the id | reason |
| P, AS | New hash, grant active | New | A proven session is still signed in | approval: goes on through a new session, a renewal and a proof |
| P, AR | New hash, tokens | New | No interaction | reason |
| E1, E1 | Gone | None | Both succeed; the listener may hear the id twice | two endings of one session both succeed |
| E1, EO | Gone, others gone | Kept, unless E1's | Both succeed | end held while endOthers runs |
| E1, EA | Gone | None | Both succeed | end held while endAll runs |
| E1, G | Gone | None for it | Both succeed | end held while purge runs |
| E1, AW | Grant inactive, then removed by the second look | None for it | The approval fails | approval: with end before the second look |
| E1, AS | Ended first: no grant. Looked first: grant active | None for it | Ended first: no approval, no token. Looked first: the approval stands | approval: with end before the second look; stands when the session ends after it |
| E1, AR | Tokens if activated | None for it | An activated code is redeemed; one not activated is not | approval: stands when the session ends after the second look |
| EO, EO | Only a session both keep | That one, if any | Two calls keeping different sessions can end both | two calls that keep different sessions end both |
| EO, EA | Gone | None | Both succeed | endOthers held while endAll runs |
| EO, G | Kept one, unless expired | Kept one | Both succeed | endOthers held while purge runs |
| EO, AW | As E1, AW for an ended session | Kept one | An approval by the kept session goes on | reason |
| EO, AS | As E1, AS for an ended session | Kept one | Same | approval: with endOthers before the second look |
| EO, AR | As E1, AR | Kept one | Same | reason: redemption reads no session |
| EA, EA | Gone | None | Both succeed | endAll held while endAll runs |
| EA, G | Gone | None | Both succeed | endAll held while purge runs |
| EA, AW | As E1, AW | None | The approval fails | approval: by a session already ended grants nothing |
| EA, AS | As E1, AS | None | Same as E1, AS | approval: with endAll before the second look |
| EA, AR | As E1, AR | None | Same as E1, AR | reason: redemption reads no session |
| G, G | Expired gone | Live ones | Both succeed | two purges at once both succeed |
| G, AW | Grant inactive | Live ones | A purge removes only an expired session, which the second look refuses | approval: with expiry before the second look |
| G, AS | No grant if the session expired | Live ones | Expired counts as ended, purged or not | approval: with expiry before the second look |
| G, AR | Tokens if activated | Live ones | No interaction | reason |
| AW, AW | Device: the later write names the grant. Browser: one | Current | Only the named grant activates; the other gets "unavailable" or `invalid_request` | issuer: loses to a later approval; consent failures and an approve/deny race. store: activates only the grant the pending code names |
| AW, AS | Grant active only for the write the record still names | Current | A denial or later approval in between wins | issuer: loses to a denial; loses to a later approval |
| AW, AR | Unchanged | Current | The device gets `authorization_pending`; the browser has no code yet | issuer: tells a device that asks in between to keep waiting |
| AS, AS | One activation | Current | As AW, AW | issuer: loses to a later approval |
| AS, AR | Before activation: unchanged. After: tokens | Current | `authorization_pending` before, tokens after | issuer: tells a device that asks in between to keep waiting; reads again when a poll rewrites the record |
| AR, AR | One set of tokens | Current | The second gets `invalid_grant` | store: exchanges an approved code once, deleting both codes |

## A write that lands but reports failure

| Write | What happens | Proven by |
| --- | --- | --- |
| S | Read back. Landed: the cookie is returned. Not landed, or the read fails: rejects. An unread record that landed has no holder and expires. | a start reads back and returns the cookie |
| R | Read back. Landed: the cookie is sent. Otherwise the session already read is served without one, and the failure is reported. | a renewal reads back; a renewal that never lands |
| P | Read back, twice if the first read fails. New hash: succeeds with the new cookie. Old hash: rejects, and the old cookie works. Both reads fail: rejects; if the write landed the old cookie is refused and the new one was never sent, so the person signs in again. There is never a moment when both work. | a proof reads back; a proof that never lands; a proof whose first read back fails; a proof that cannot be read back |
| E1, EO, EA | Read back. Gone: succeeds. Still there, readable or not: rejects. Read fails: rejects, and the listener is told anyway, because closing a live connection too often is safe. Ending again is safe. | an ending reads back; an ending that cannot be read back; an ending that never lands does not count it as gone |
| G | The listener is told what was removed, then the failure reaches the caller of `purge`, or the platform, which runs the alarm again. The retry removes and reports the rest. | a purge that fails rejects, and with its retry reports every removal once |
| S, P in an object, setting the alarm | The alarm is set before the write, so a failure stores nothing. An alarm for a write that never happened finds nothing and moves on. | a start either rejects and stores nothing; a proof with a sooner expiry is never stored without its alarm |
| AW | The request fails. The grant is inactive and no code was sent. A device keeps waiting and can be approved again. | issuer: replaces the grant of an approval that never finished |
| Activation (in AS) | Read back. Activated: succeeds. Otherwise the request fails and nothing is redeemable. | issuer: succeeds when the activating write lands and reports failure |

A write reported as failed that lands after the read back has, except for a removal, the same result as "read fails" above: at worst the person signs in again. A removal (E1, EO, EA) that lands after the read back found the session still there is different: the ending rejected, the session ends anyway, and the listener is never told of it, because running the ending again no longer finds it.

## A store read that fails

`lookup`, `list`, `issuerSession`, `stillSignedIn`, `proveAgain` and every ending reject. Nothing is written. A second look that rejects means the approval is not activated: what was written is removed where possible and the request fails. Cases: every call rejects and nothing changes; approval: grants nothing when the second look cannot read.

## Approval, as the issuer stores it

No new field and no new status value. The approval write stores the grant with `active: false`, which nothing lists or redeems, and for a device stores `grantId` on a record that stays `pending`, so a poll, from this release or the one before, answers `authorization_pending`. The activating write sets the grant active and the device record approved in one batch, only while the record is pending, unexpired and still names that grant. When the session has ended, the grant and code are removed and the device record's `grantId` cleared. A crash between the two writes leaves an inactive grant that nothing can use.

A browser approval consumes its consent form in the first write, so after any failure the person starts the authorization again.
