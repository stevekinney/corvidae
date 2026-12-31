/**
 * Why a catalog model can't be set up, in a sentence written for whoever runs the agent: what is
 * missing or turned off, and the name of the secret to save, never its value. An agent file whose
 * model throws it is `unknown-model` with that sentence. Any other error is one nobody wrote for a
 * page and can name a key or a path, so the agent says only that the model could not be set up, and
 * the host's log holds the cause (COR-3670).
 *
 * Its `name` stays `Error`. A failed run keeps the name of what it met, and a host that withholds a
 * model from somebody answers with a plain `Error` of the same words: another name here would tell
 * the two apart.
 */
export class ModelSetupError extends Error {}
