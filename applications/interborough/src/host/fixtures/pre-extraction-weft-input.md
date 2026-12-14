# Pre-extraction Interborough input capture

`pre-extraction-weft-input.json` contains synthetic SQLite records captured at Corvidae revision `5064e6f91129487b58338b02ca0d73db29da0553`. The local `startHost` served a deterministic agent with no provider or plugin credentials. The local owner started a Chat with `Start`. The first step committed a tool result. While the second step was blocked, `input-a` and `input-b` were admitted through `bureau.contexts.input`. The capturing process was killed after both admissions.

The fixture contains the base64-encoded storage values and the deployment, workspace, session and run identifiers needed to reopen them. Recovery runs five minutes after capture, past the dead writer's lease and before the accepted input deadlines. The test loads the recorded bytes into a disposable local home and never regenerates them.
