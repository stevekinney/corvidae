# Host eligibility

`@lostgradient/host-eligibility` is a host's side of provider eligibility over `@lostgradient/model-connections` admission. One adapter, `createHostEligibility`, answers whether the host may offer a connection, whether a person may connect it, whether a call may run now, and what is recorded when a call fails. `chatgptEligibility` binds it to the ChatGPT plan's declaration, which allows only a user's own installation, and `installationEnvironment` says when a home is one. Interborough and the personal Worker use it. It is private and is not published.

The host's selections and blocked generations are one persisted record, version 1, under the key `eligibility-state` of the host's credential store. `eligibility-state-format.test.ts` pins its bytes.

`@lostgradient/host-eligibility/testing` exports `callBound`, which makes one call the way production does.
