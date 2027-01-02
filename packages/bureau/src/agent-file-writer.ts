/**
 * Writing agent files (COR-1524): `create`, `update`, and `delete` through the same files the
 * catalog loads.
 *
 * A write goes to a temporary dotfile in the same directory and is renamed into place, so a
 * reader (the catalog's own watcher included) never sees half a file. `update` and `delete` take
 * the SHA-256 of the bytes the caller last read and refuse with an {@link AgentFileConflictError}
 * when the file has changed since. Writes are serialized in this process.
 *
 * The write goes through the agent source (COR-1702): `source.write` and `source.delete` compare
 * against the hash the caller read as late as possible and reject with a `SourceConflictError`,
 * which this module reports as the {@link AgentFileConflictError} callers know. The directory
 * source's atomic rename is `sources/atomic-file-writer.ts`.
 *
 * @module agent-file-writer
 */

import { createHash } from 'node:crypto';

import {
  AGENT_FILE_SIZE_LIMIT,
  AGENT_REFERENCE_SIZE_LIMIT,
  AgentFileConflictError,
  AgentFileError,
  AgentReferenceConflictError,
  type AgentFileDefinition,
  type AgentFileDefinitionInput,
  type AgentFileProblem,
  agentFileInputOf,
  checkAgentIdentifier,
  decodeAgentFile,
  hashAgentFileBytes,
  parseAgentFile,
  resolveAgentFileDefinition,
  serializeNewAgentFile,
  serializeUpdatedAgentFile,
  type CodexAgentBilling,
  updatedCodex,
} from './agent-file';
import type { HiddenModel } from './agent-models';
import { type AgentReferenceDigest, loadReferenceDocuments } from './agent-reference-documents';
import {
  type ApprovalChanges,
  approvalsOfDefinition,
  assertApprovalChange,
  copiedApprovals,
  type ToolDefaults,
  unversionedTool,
} from './approval-loosening';
import { isNamespacedIdentifier } from './namespaced-identifier';
import {
  type AgentSource,
  type DefinitionEntry,
  SourceConflictError,
  SourceReadOnlyError,
} from './sources/definition-source';
import type { ToolApprovalMode } from './tool-approval';

/**
 * COR-3265 — the `codex.billing` a write leaves as it was, with the model it was saved beside. Such
 * a write is saved while Codex uses the other payer, because it does not choose one.
 */
export interface KeptCodexPayer {
  readonly billing: CodexAgentBilling;
  readonly model: string;
  /** The rows withheld from the caller who named the source: one on such a row keeps nothing. */
  readonly hides?: HiddenModel | undefined;
}

/**
 * COR-3670 — who a write is from, for a definition that names a Worker. The Worker is judged unless
 * the write leaves the choice as `held` has it.
 */
export interface WorkerChoiceWrite {
  /** What the file, or the file being renamed, says now. */
  readonly held?: AgentFileDefinition | undefined;
  /** The rows withheld from the caller: a Worker on one is a Worker nobody paired. */
  readonly hides?: HiddenModel | undefined;
  /**
   * Anyone but a signed-in person made the write, such as an API key. They never choose a Worker,
   * whoever paired it, nor save an agent that works in one of the host's own folders.
   * `approvalChangesOf` says so and not `starterOf`, which counts every credential that is no API
   * key as a person.
   */
  readonly byKey?: boolean | undefined;
}

export interface AgentFileWriterDependencies {
  readonly source: AgentSource;
  /**
   * The checks that depend on the deployment: a reserved identifier, the model, the tools. `before`
   * is what the file holds now, for an update: a skill it already lists is not a new grant. `kept`
   * is the payer the write keeps, which never comes from `before`: a copy has no `before`. A Worker
   * this write may not choose is refused by throwing (COR-3670), because it is no problem of a file.
   */
  validate(
    id: string,
    definition: AgentFileDefinition,
    before: AgentFileDefinition | undefined,
    referenceDefinitionId: string | undefined,
    kept: KeptCodexPayer | undefined,
    workerWrite: WorkerChoiceWrite,
  ): AgentFileProblem | undefined | Promise<AgentFileProblem | undefined>;
  /** COR-3265 — the payer Codex would use for `definition` now, or none while it cannot run. */
  codexBilling(definition: AgentFileDefinition): CodexAgentBilling | undefined;
  /**
   * Reads the level each tool with no `approvals` entry is enforced at, `undefined` for one the
   * deployment does not hold. A write that may only make approvals stricter is compared with it.
   */
  defaultApprovals?(): Promise<ToolDefaults>;
  /**
   * The definition `id` was last saved with, also after its file was deleted. A file created under
   * the identifier is compared with it.
   */
  lastSaved?(id: string): Promise<AgentFileDefinition | undefined>;
  /** The definition as the source holds it now, read from the source and not from the last scan. */
  read(id: string): Promise<DefinitionEntry | undefined>;
  /** Reload the source after a write; resolves once the catalog reflects it, rejects if it cannot. */
  refresh(): Promise<void>;
  /** Refuses a managed source write while a durable saved-ID cutover owns this identifier. */
  assertWriteAllowed?(id: string): Promise<void>;
  /**
   * Takes the durable admission that fences a managed source CAS from a saved-ID reservation.
   * External source edits do not use this path and remain ordinary source conflicts.
   */
  admitSourceWrite?(id: string): Promise<() => Promise<void>>;
  /**
   * Returns the hash of a completed rename's exact source marker when this
   * create may atomically replace it. Any other existing file remains owned
   * by its writer and is treated as an ordinary create conflict.
   */
  reclaimRetirementMarker?(id: string): Promise<string | undefined>;
  /**
   * Called before a write reaches the source, with the hash the bytes will have and who is saving
   * them (COR-1815), so the version the catalog records for that hash names the saver and not the
   * watcher that may see the file first. Returns the call that ends the declaration, which the
   * writer makes once the write has settled, whatever its outcome. `textUnread` says that the bytes
   * hold text a hand put there that the saver didn't say they were shown (COR-3736).
   */
  expectSave?(
    id: string,
    hash: string,
    savedBy: string | undefined,
    textUnread: boolean,
  ): () => void;
  /**
   * COR-3421 — called once the catalog reflects a write, with the hash now on disk, who saved it
   * and the documents they read, so the revision it made names its editor. A save records its author
   * for the file and the documents they read (COR-3670): with `read` undefined it records nobody,
   * and where the catalog now holds other documents it records nothing. Never rejects.
   */
  recordEditor?(
    id: string,
    hash: string,
    savedBy: string | undefined,
    read: readonly AgentReferenceDigest[] | undefined,
  ): Promise<void>;
  /**
   * COR-3670 — the documents of the file `id` when `savedBy` is the recorded author of the file, at
   * `hash`, and of those documents as they are, and `undefined` when somebody else is, or nobody. A
   * write that sends only a part of the file names its author by it.
   */
  documentsSavedBy?(
    id: string,
    savedBy: string | undefined,
    hash: string,
  ): Promise<readonly AgentReferenceDigest[] | undefined>;
  /**
   * COR-3736 — whether a save over the file `id` at `hash` may name its author as far as the file's
   * own text goes: `shownHash` is that file, or no hand changed its text since it was saved.
   */
  textRead?(id: string, hash: string, shownHash: string | undefined): Promise<boolean>;
  /**
   * COR-3736 — what a copy of the agent `from` takes from it: `named`, whether `savedBy` is its
   * recorded author, and `read`, whether no hand changed its text since it was saved. Both hold for a
   * plugin's agent, and for one that doesn't exist. Neither holds when `readHash`, the file the copy
   * was made from, isn't the one `from` holds.
   */
  copyRead?(
    from: string | undefined,
    savedBy: string | undefined,
    readHash: string | undefined,
  ): Promise<{ readonly read: boolean; readonly named: boolean }>;
  /**
   * COR-3670 — whether a save of `id` that changes nothing names the person who made it, from whom
   * `hides` withholds rows.
   */
  unchangedSaveNames?(id: string, hides: HiddenModel | undefined): Promise<boolean>;
  /** COR-3421 — drops the editor of the file `id` named: that file is gone. */
  forgetEditor?(id: string): Promise<() => Promise<void>>;
}

/** Who is saving a write, for the version it produces. */
export interface AgentFileSaveOptions {
  /**
   * The principal saving the file, recorded as the version's `savedBy`. Omitted, the write is
   * recorded as made by the deployment's anonymous local owner: a write through the writer is
   * never recorded as an edit outside it.
   */
  readonly savedBy?: string | undefined;
  /**
   * Which changes to approvals the write may make: `stricter` refuses one that loosens them with an
   * `ApprovalLooseningError`, judged on the state the write replaces, and writes nothing. Omitted,
   * any.
   */
  readonly approvalChanges?: ApprovalChanges | undefined;
  /**
   * The rows withheld from the caller. A `copyOf` that runs on one is no source at all, and a write
   * can't choose a Worker that is one (COR-3670). A caller whose `approvalChanges` is `stricter`,
   * which is anyone but a signed-in person, can choose none.
   */
  readonly hides?: HiddenModel | undefined;
  /**
   * COR-3670 — the reference documents as the saver read them, the `path` and `digest` a read
   * returned. A document the definition lists that has another digest now, or that isn't here, is
   * refused with an `AgentReferenceConflictError` that names it, and nothing is written. A save
   * records its author for the file and the documents they read, so one that omits this, for a
   * definition that lists documents, is saved and records nobody.
   */
  readonly expectedReferences?: readonly AgentReferenceDigest[] | undefined;
  /**
   * A listed document that `expectedReferences` lacks is no refusal, and the save records nobody: a
   * restored version lists documents that a read of the current file doesn't show.
   */
  readonly acceptsUnreadReferences?: boolean | undefined;
  /**
   * COR-3736 — the hash of the file whose text the saver was shown, which is the one the write
   * replaces. Where text was changed outside the writer since it was last saved, a save that omits
   * this, or that names another file, is made and records nobody. A caller whose `approvalChanges` is
   * `stricter`, which is anyone but a signed-in person, was shown nothing.
   */
  readonly shownHash?: string | undefined;
  /**
   * COR-3736 — the definition itself holds text that nobody saved here, as a restored version can:
   * the save is made and records nobody, unless the file holds that definition already.
   */
  readonly textUnread?: boolean | undefined;
}

/** What a create may say besides who saves it. Nothing of it is stored but the saver. */
export interface AgentFileCreateOptions extends Omit<AgentFileSaveOptions, 'shownHash'> {
  /**
   * COR-3265 — the file agent the definition was copied from. A copy that keeps the source's
   * `codex.billing` is created while Codex uses the other payer. A source that does not exist, or
   * that says another, changes nothing. A write that may only make approvals `stricter` is also
   * compared with it. A copy records its author only when they are the recorded author of the source
   * (COR-3736).
   */
  readonly copyOf?: string | undefined;
  /**
   * COR-3736 — the hash of the file the copy was made from, as the caller read it. Where `copyOf` holds
   * another file, the copy records nobody and its text is still to be read. Left out, the copy is
   * taken to be of the file `copyOf` holds.
   */
  readonly copyOfHash?: string | undefined;
}

/** What a successful write reports: the identifier and the hash of the file now on disk. */
export interface AgentFileWriteResult {
  readonly id: string;
  readonly hash: string;
  /** What the save leaves for a person to do, when it does (COR-3736): {@link TEXT_UNREAD_WARNING}. */
  readonly warning?: string;
}

/** Said after a save that leaves text in the file which nobody has read and saved here (COR-3736). */
const TEXT_UNREAD_WARNING =
  'This file holds text from outside Interborough that nobody has read and saved there, so a signed-in person has to open the agent in Interborough and save it before a Worker can run it.';

/** A UTF-8 reference document staged with a saved agent definition. */
export interface AgentReferenceDocument {
  readonly path: string;
  readonly text: string;
}

export interface AgentFileWriter {
  /** The file's text and hash, or `undefined` when there is no such file. */
  read(id: string): Promise<{ readonly hash: string; readonly text: string } | undefined>;
  /**
   * Writes a new file. A Codex agent whose definition names no `codex.billing` is written with the
   * payer Codex uses now (COR-3265), so a later sign-out never moves it to the other one.
   */
  create(
    id: string,
    definition: AgentFileDefinitionInput,
    options?: AgentFileCreateOptions,
  ): Promise<AgentFileWriteResult>;
  update(
    id: string,
    definition: AgentFileDefinitionInput,
    options: { readonly expectedHash: string } & AgentFileSaveOptions,
  ): Promise<AgentFileWriteResult>;
  /**
   * Delete the agent's file, if it still hashes to `expectedHash`. With `dryRun` it makes the same
   * checks (the identifier, the file's presence and its hash) and so refuses as the real call
   * refuses, then removes nothing and resolves as the real call does.
   */
  delete(
    id: string,
    options: { readonly expectedHash: string; readonly dryRun?: boolean | undefined },
  ): Promise<AgentFileWriteResult>;
  /**
   * Publish the unchanged bytes of `from` at a previously absent `to`, fenced
   * on `from` and on absence of `to`.  A saved-ID executor calls this only
   * after its durable intent has hidden `to` from discovery; this primitive
   * never uses the filesystem rename operation, which overwrites a target.
   */
  publishRenameTarget(
    from: string,
    to: string,
    options: {
      readonly expectedHash: string;
      readonly savedBy?: string | undefined;
      readonly target?: NonNullable<
        import('./agent-id-rename-store').AgentIdRenameRecord['target']
      >;
      /** COR-3736 — `from` holds text that a hand put there and that nobody saved. */
      readonly textUnread?: boolean | undefined;
    },
  ): Promise<AgentFileWriteResult>;
  /**
   * Preflight and freeze an edited target before a durable ID-change reservation. With `frozen`, a
   * target an interrupted change already froze, it is checked and returned as it is.
   */
  prepareRenameTarget(
    from: string,
    to: string,
    options: {
      readonly expectedHash: string;
      readonly inputHash: string;
      readonly definition: AgentFileDefinitionInput;
      readonly referenceDocuments?: readonly AgentReferenceDocument[] | undefined;
      readonly frozen?: import('./agent-id-rename-store').AgentIdRenameRecord['target'];
    } & Pick<
      AgentFileSaveOptions,
      'approvalChanges' | 'hides' | 'expectedReferences' | 'shownHash'
    >,
  ): Promise<{
    readonly target: NonNullable<import('./agent-id-rename-store').AgentIdRenameRecord['target']>;
    /** The documents the caller read or sent, or `undefined` when they name nobody. */
    readonly read: readonly AgentReferenceDigest[] | undefined;
  }>;
  /** Retire the old source after every dependent reference has cut over. */
  retireRenameSource(
    id: string,
    options: { readonly expectedHash: string },
  ): Promise<AgentFileWriteResult>;
  /**
   * COR-1873 — copy the plugin agent `id` (`plugin:name`) into the owner's source as `name.md`,
   * an agent the owner can edit. A tool the file names with a pinned version (`plugin:tool@1.2.0`)
   * is written unversioned (`plugin:tool`), so the copy uses whichever version is loaded. Refuses
   * with `agent-file-exists` when the owner already has `name`, `agent-file-not-found` when there is
   * no such plugin agent, and `agent-file-has-references` for an agent whose `references` name
   * documents beside the plugin's files, which the copy could not read. A copy that may only make
   * approvals `stricter` states the stricter of the source's level and the default for each tool.
   */
  duplicate(id: string, options?: AgentFileSaveOptions): Promise<AgentFileWriteResult>;
  /** Adds a UTF-8 text document beside a saved agent and records its reserved path. */
  addReference(
    id: string,
    name: string,
    content: string,
    options: { readonly expectedHash: string } & AgentFileSaveOptions,
  ): Promise<AgentFileWriteResult & { readonly path: string }>;
}

function refuse(problem: AgentFileProblem): never {
  throw new AgentFileError(problem.code, problem.message, problem);
}

/** The payer `definition` names, for a write that leaves it as it was (COR-3265). */
function payerOf(definition: AgentFileDefinition): KeptCodexPayer | undefined {
  const billing = definition.codex?.billing;
  return billing === undefined ? undefined : { billing, model: definition.model };
}

/** How a write by the caller of `options` may choose a Worker, over `held` (COR-3670). */
function workerWriteOf(
  { approvalChanges, hides }: Pick<AgentFileSaveOptions, 'approvalChanges' | 'hides'>,
  held?: AgentFileDefinition,
): WorkerChoiceWrite {
  return { held, hides, byKey: approvalChanges === 'stricter' };
}

/** What a write that leaves `textUnread` in the file says of it (COR-3736). */
export function warningOf(textUnread: boolean): Pick<AgentFileWriteResult, 'warning'> {
  return textUnread ? { warning: TEXT_UNREAD_WARNING } : {};
}

/** The file whose text a save says its person was shown (COR-3736): only a signed-in person is. */
function shownTo({
  approvalChanges,
  shownHash,
}: Pick<AgentFileSaveOptions, 'approvalChanges' | 'shownHash'>): string | undefined {
  return approvalChanges === 'stricter' ? undefined : shownHash;
}

/** `codex` asking as a Codex agent whose file does not say, which is the strictest it can. */
function withDefaultCodexApprovals(
  codex: AgentFileDefinitionInput['codex'],
): AgentFileDefinitionInput['codex'] {
  if (codex == null) return codex;
  const { approvals: _approvals, ...rest } = codex;
  return rest;
}

export function createAgentFileWriter(dependencies: AgentFileWriterDependencies): AgentFileWriter {
  const { source } = dependencies;
  let tail: Promise<unknown> = Promise.resolve();
  /** Run `work` after every earlier write has settled: writes are serialized in this process. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work, work);
    tail = result.catch(() => undefined);
    return result;
  }

  /** The error for a source that found the file in a state the caller did not expect. */
  function conflictOf(error: SourceConflictError): AgentFileError {
    const { id, expectedHash, actualHash } = error;
    if (actualHash === null) {
      return new AgentFileError('agent-file-not-found', `There is no agent file for "${id}".`);
    }
    return expectedHash === null
      ? new AgentFileConflictError(
          'agent-file-exists',
          `An agent file for "${id}" already exists.`,
          actualHash,
        )
      : new AgentFileConflictError(
          'agent-file-changed',
          `The file for "${id}" has changed since it was read.`,
          actualHash,
        );
  }

  async function throughSource<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SourceReadOnlyError) throw readOnly(error.id, error.plugin);
      throw error instanceof SourceConflictError ? conflictOf(error) : error;
    }
  }

  /** The refusal of a write to an agent a plugin's read-only layer holds (COR-1873). */
  function readOnly(id: string, plugin: string): AgentFileError {
    return new AgentFileError('agent-file-read-only', new SourceReadOnlyError(id, plugin).message);
  }

  /**
   * COR-3421 — runs `remove` with the file's editor already dropped, so a process that stops after
   * it leaves none behind for the same content made again. A refused removal puts it back.
   */
  async function forgettingEditor(id: string, remove: () => Promise<unknown>): Promise<void> {
    const restore = await dependencies.forgetEditor?.(id);
    try {
      await remove();
    } catch (error) {
      await restore?.();
      throw error;
    }
  }

  /** The file's bytes, which must still hold `expectedHash`. */
  async function readExisting(id: string, expectedHash: string): Promise<Uint8Array> {
    const entry = await dependencies.read(id);
    if (entry === undefined) throw conflictOf(new SourceConflictError(id, expectedHash, null));
    if (entry.problem !== undefined) {
      throw new AgentFileError(
        'agent-file-unreadable',
        `The file for "${id}" cannot be read: ${entry.problem.message}`,
      );
    }
    if (entry.hash !== expectedHash) {
      throw conflictOf(new SourceConflictError(id, expectedHash, entry.hash));
    }
    return entry.bytes;
  }

  /**
   * COR-3670 — the documents `definition` lists, once they are the ones the saver read: `undefined`
   * when they didn't say, and a refusal that names the first that isn't. `staged` are the ones they
   * send with the save. `from` is the identifier the documents are read for.
   */
  async function readBySaver(
    from: string,
    definition: AgentFileDefinition,
    {
      expectedReferences: expected,
      acceptsUnreadReferences: acceptsUnread = false,
    }: Pick<AgentFileSaveOptions, 'expectedReferences' | 'acceptsUnreadReferences'>,
    staged: readonly AgentReferenceDocument[] = [],
  ): Promise<readonly AgentReferenceDigest[] | undefined> {
    const paths = definition.references ?? [];
    if (paths.length === 0) return [];
    const sent = new Map(
      staged.map(({ path, text }) => [path, hashAgentFileBytes(new TextEncoder().encode(text))]),
    );
    const beside = paths.filter((path) => !sent.has(path));
    if (expected === undefined && beside.length > 0) return undefined;
    const loaded = await loadReferenceDocuments(source, beside, undefined, from);
    if (!loaded.ok) return refuse(loaded.problem);
    const read = new Map(expected?.map(({ path, digest }) => [path, digest]));
    for (const { path, digest } of loaded.documents) {
      if (read.get(path) === digest) sent.set(path, digest);
      else if (read.has(path) || !acceptsUnread) throw new AgentReferenceConflictError(path);
    }
    if (paths.some((path) => !sent.has(path))) return undefined;
    return paths.map((path) => ({ path, digest: sent.get(path)! }));
  }

  const textRead = async (id: string, hash: string, shownHash: string | undefined) =>
    (await dependencies.textRead?.(id, hash, shownHash)) !== false;

  /** Replace the file, which must still hold `expectedHash`, with `bytes`. */
  async function replace(
    id: string,
    bytes: Uint8Array,
    expectedHash: string | null,
    savedBy: string | undefined,
    read: readonly AgentReferenceDigest[] | undefined,
    textUnread: boolean,
    confirmed?: () => void,
    cutoverWrite = false,
    renameFrom?: string,
  ): Promise<AgentFileWriteResult> {
    if (!cutoverWrite) await dependencies.assertWriteAllowed?.(id);
    const releaseAdmission = cutoverWrite ? undefined : await dependencies.admitSourceWrite?.(id);
    // Declared before the source sees the bytes: a watcher that scans the new file in the gap
    // between the write and this call would otherwise record it as an edit made outside the writer.
    const endSave = dependencies.expectSave?.(id, hashAgentFileBytes(bytes), savedBy, textUnread);
    try {
      // A file made again with the content of one that is gone is its maker's, not the last one's.
      if (expectedHash === null && !cutoverWrite && (await dependencies.read(id)) === undefined) {
        await dependencies.forgetEditor?.(id);
      }
      const written = await throughSource(() =>
        source.write(id, bytes, {
          expectedHash,
          ...(renameFrom === undefined ? {} : { renameFrom }),
        }),
      );
      confirmed?.();
      await dependencies.refresh();
      // A rename cutover records its editor when it retires the source.
      if (!cutoverWrite) {
        await dependencies.recordEditor?.(id, written.hash, savedBy, read);
      }
      // A save that put the last saved text back leaves nothing to read.
      const unread = textUnread && !(await textRead(id, written.hash, undefined));
      return { id, hash: written.hash, ...warningOf(unread) };
    } finally {
      endSave?.();
      await releaseAdmission?.();
    }
  }

  function checkIdentifier(id: string): void {
    // A plugin's agent is never written, whether or not the plugin is loaded (COR-1873).
    if (isNamespacedIdentifier(id)) throw readOnly(id, id.slice(0, id.indexOf(':')));
    const problem = checkAgentIdentifier(id);
    if (problem !== undefined) refuse(problem);
  }

  function referencePath(id: string, name: string): string {
    if (name === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
      throw new AgentFileError('invalid-reference-name', 'A reference document needs a file name.');
    }
    if (name.toLowerCase().endsWith('.pdf')) {
      throw new AgentFileError(
        'unsupported-reference-type',
        'PDF files cannot be reference documents.',
      );
    }
    return `references/${id}/${name}`;
  }

  /**
   * COR-3265 — `input` naming the payer Codex uses now, for a new Codex agent that names none. A
   * definition that is no agent file is left for {@link checkWritable} to refuse.
   */
  function withPayer(id: string, input: AgentFileDefinitionInput): AgentFileDefinitionInput {
    if (input.codex == null || input.codex.billing != null) return input;
    const text = decodeAgentFile(serializeNewAgentFile(input));
    const parsed = text === undefined ? undefined : parseAgentFile(id, text);
    if (parsed?.ok !== true) return input;
    const billing = dependencies.codexBilling(parsed.file.definition);
    return billing === undefined ? input : { ...input, codex: { ...input.codex, billing } };
  }

  const readDefaults = async (): Promise<ToolDefaults> =>
    (await dependencies.defaultApprovals?.()) ?? { defaultOf: () => undefined };

  /**
   * Refuses a write that loosens approvals when its caller may not: `next` is compared with the
   * definition it replaces.
   */
  async function checkReplaced(
    changes: ApprovalChanges | undefined,
    before: AgentFileDefinition,
    next: AgentFileDefinition,
  ): Promise<void> {
    if (changes !== 'stricter') return;
    assertApprovalChange(changes, approvalsOfDefinition(before), approvalsOfDefinition(next), {
      ...(await readDefaults()),
      identityOf: unversionedTool,
    });
  }

  /**
   * Refuses a new file that is looser than its caller may make one: `next` is compared with the
   * defaults, with the last definition saved under `id`, and with `copied`, the definition it is a
   * copy of.
   */
  async function checkCreated(
    changes: ApprovalChanges | undefined,
    id: string,
    next: AgentFileDefinition,
    copied?: AgentFileDefinition,
  ): Promise<void> {
    if (changes !== 'stricter') return;
    const comparison = { ...(await readDefaults()), identityOf: unversionedTool };
    const after = approvalsOfDefinition(next);
    assertApprovalChange(changes, {}, after, comparison);
    const last = await dependencies.lastSaved?.(id);
    if (last !== undefined) {
      assertApprovalChange(changes, approvalsOfDefinition(last), after, comparison);
    }
    if (copied === undefined) return;
    // A copy may leave a tool of its source out: it is compared by the tools it has.
    const has = new Set(next.tools.map(unversionedTool));
    const held = approvalsOfDefinition(copied);
    const shared = [...(held.tools ?? [])].filter(([tool]) => has.has(unversionedTool(tool)));
    assertApprovalChange(changes, { ...held, tools: new Map(shared) }, after, comparison);
  }

  /** The definition the file `id` holds, or none where there is none or it cannot be read. */
  async function definitionInFile(
    id: string,
    hash?: string,
  ): Promise<AgentFileDefinition | undefined> {
    if (!isNamespacedIdentifier(id) && checkAgentIdentifier(id) !== undefined) return undefined;
    const entry = await dependencies.read(id).catch(() => undefined);
    if (entry === undefined || entry.problem !== undefined) return undefined;
    if (hash !== undefined && entry.hash !== hash) return undefined;
    const text = decodeAgentFile(entry.bytes);
    const parsed = text === undefined ? undefined : parseAgentFile(id, text);
    return parsed?.ok === true ? parsed.file.definition : undefined;
  }

  /** The payer the file `id` names, or none where it has none or cannot be read. */
  async function payerInFile(id: string, hash?: string): Promise<KeptCodexPayer | undefined> {
    const definition = await definitionInFile(id, hash);
    return definition === undefined ? undefined : payerOf(definition);
  }

  /** What the copy of `definition` asks: as its source does, or the stricter of that and the defaults. */
  async function approvalsOfCopy(
    definition: AgentFileDefinition,
    changes: ApprovalChanges | undefined,
  ): Promise<Record<string, ToolApprovalMode> | null> {
    const stated = new Map(Object.entries(definition.approvals ?? {}));
    const defaults = changes === 'stricter' ? await readDefaults() : undefined;
    const approvals =
      defaults === undefined
        ? Object.fromEntries([...stated].map(([tool, mode]) => [unversionedTool(tool), mode]))
        : copiedApprovals(
            definition.tools.map((tool) => ({
              name: unversionedTool(tool),
              entry: stated.get(tool),
              sourceDefault: defaults.defaultOf(tool),
            })),
            defaults,
          );
    return definition.approvals === undefined && Object.keys(approvals).length === 0
      ? null
      : { ...approvals };
  }

  /** The copy of the plugin agent `id` the owner's `name.md` holds. */
  async function duplicateBytes(
    id: string,
    changes: ApprovalChanges | undefined,
  ): Promise<{ name: string; bytes: Uint8Array; kept: KeptCodexPayer | undefined }> {
    if (!isNamespacedIdentifier(id)) {
      throw new AgentFileError(
        'invalid-identifier',
        `"${id}" is not a plugin's agent: only a plugin:name agent can be duplicated.`,
      );
    }
    const name = id.slice(id.indexOf(':') + 1);
    const entry = await dependencies.read(id);
    if (entry === undefined) throw conflictOf(new SourceConflictError(id, '', null));
    if (entry.problem !== undefined) {
      throw new AgentFileError(
        'agent-file-unreadable',
        `The file for "${id}" cannot be read: ${entry.problem.message}`,
      );
    }
    const text = decodeAgentFile(entry.bytes);
    const parsed = text === undefined ? undefined : parseAgentFile(id, text);
    if (parsed === undefined || !parsed.ok) {
      throw new AgentFileError(
        'agent-file-unreadable',
        `The file for "${id}" cannot be read as an agent file, so it cannot be duplicated.`,
        parsed?.ok === false ? parsed.problem : undefined,
      );
    }
    const { definition, raw } = parsed.file;
    if (definition.references !== undefined && definition.references.length > 0) {
      throw new AgentFileError(
        'agent-file-has-references',
        `"${id}" names reference documents that sit beside the plugin's files, so it cannot be duplicated.`,
      );
    }
    const input = withPayer(name, agentFileInputOf(definition));
    const bytes =
      serializeUpdatedAgentFile(name, parsed.file, {
        ...input,
        ...(changes === 'stricter' ? { codex: withDefaultCodexApprovals(input.codex) } : {}),
        // A file without a `name` is labelled by its identifier, which the copy changes.
        name: Object.hasOwn(raw, 'name') ? definition.name : undefined,
        tools: definition.tools.map(unversionedTool),
        approvals: await approvalsOfCopy(definition, changes),
        // COR-2234: the copy records the agent it came from and the `hash` of its file now, which
        // replaces any `from` the source's own file holds.
        from: { agent: id, version: entry.hash },
      }) ?? entry.bytes;
    return { name, bytes, kept: payerOf(definition) };
  }

  /** Refuse unless `bytes` would load as a usable agent named `id`; answers what they define. */
  async function checkWritable(
    id: string,
    bytes: Uint8Array,
    before: AgentFileDefinition | undefined,
    options: {
      readonly skipReferences?: boolean;
      readonly referenceDefinitionId?: string;
      readonly kept?: KeptCodexPayer | undefined;
      readonly worker: WorkerChoiceWrite;
    },
  ): Promise<AgentFileDefinition> {
    if (bytes.length > AGENT_FILE_SIZE_LIMIT) {
      refuse({
        code: 'file-too-large',
        message: `An agent file may be at most ${AGENT_FILE_SIZE_LIMIT} bytes.`,
      });
    }
    const text = decodeAgentFile(bytes);
    const parsed = text === undefined ? undefined : parseAgentFile(id, text);
    if (parsed === undefined || !parsed.ok) {
      refuse(
        parsed?.ok === false
          ? parsed.problem
          : { code: 'not-utf8', message: 'The agent file is not valid UTF-8.' },
      );
    }
    const definition = options.skipReferences
      ? resolveAgentFileDefinition(id, {
          ...agentFileInputOf(parsed.file.definition),
          references: null,
        })
      : parsed.file.definition;
    const problem = await dependencies.validate(
      id,
      definition,
      before,
      options.referenceDefinitionId,
      options.kept,
      options.worker,
    );
    if (problem !== undefined) refuse(problem);
    return definition;
  }

  async function writeRenameReferences(
    id: string,
    definition: AgentFileDefinition,
    documents: readonly AgentReferenceDocument[],
    referenceDefinitionId?: string,
  ): Promise<void> {
    if (documents.length === 0) return;
    if (source.writeSibling === undefined) {
      throw new AgentFileError(
        'agent-file-read-only',
        `The agent file for "${id}" cannot add reference documents.`,
      );
    }
    const references = new Set(definition.references ?? []);
    const paths = new Set<string>();
    for (const document of documents) {
      const bytes = new TextEncoder().encode(document.text);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const prefix = `references/${id}/${digest}/`;
      if (!document.path.startsWith(prefix) || document.path.slice(prefix.length) === '') {
        throw new AgentFileError(
          'invalid-frontmatter',
          `A staged reference document must be under ${JSON.stringify(`references/${id}/`)} with its content digest and one filename.`,
        );
      }
      if (!references.has(document.path) || paths.has(document.path)) {
        throw new AgentFileError(
          'invalid-frontmatter',
          `The staged reference document ${JSON.stringify(document.path)} must be listed once in references.`,
        );
      }
      paths.add(document.path);
    }
    for (const document of documents) {
      const bytes = new TextEncoder().encode(document.text);
      try {
        await source.writeSibling(document.path, bytes, {
          definitionId: referenceDefinitionId ?? id,
        });
      } catch (error) {
        if (!(error instanceof SourceConflictError) || error.expectedHash !== null) throw error;
        const existing = await source.readSibling(document.path, {
          limit: bytes.byteLength,
          definitionId: referenceDefinitionId ?? id,
        });
        if (
          existing.kind !== 'found' ||
          existing.bytes.byteLength !== bytes.byteLength ||
          !existing.bytes.every((byte, index) => byte === bytes[index])
        ) {
          throw error;
        }
      }
    }
  }

  return {
    async read(id) {
      // A plugin's agent can be read, only not written.
      if (!isNamespacedIdentifier(id)) checkIdentifier(id);
      const entry = await dependencies.read(id);
      if (entry === undefined) return undefined;
      if (entry.problem !== undefined) {
        throw new AgentFileError(
          'agent-file-unreadable',
          `The file for "${id}" cannot be read: ${entry.problem.message}`,
        );
      }
      const text = decodeAgentFile(entry.bytes);
      if (text === undefined) {
        throw new AgentFileError('not-utf8', `The file for "${id}" is not valid UTF-8.`);
      }
      return { hash: entry.hash, text };
    },

    create(id, definition, saveOptions) {
      // COR-3421: who saves is read at the call, not after the queue: the caller owns the options.
      const { savedBy, copyOf, copyOfHash, hides, approvalChanges, expectedReferences } =
        saveOptions ?? {};
      return exclusive(async () => {
        checkIdentifier(id);
        const bytes = serializeNewAgentFile(withPayer(id, definition));
        const copied = copyOf === undefined ? undefined : await definitionInFile(copyOf);
        const payer = copied === undefined ? undefined : payerOf(copied);
        const next = await checkWritable(id, bytes, undefined, {
          kept: payer === undefined ? undefined : { ...payer, hides },
          worker: workerWriteOf({ approvalChanges, hides }),
        });
        await checkCreated(approvalChanges, id, next, copied);
        const read = await readBySaver(id, next, { expectedReferences });
        const original =
          copyOf === undefined && copyOfHash === undefined
            ? undefined
            : await dependencies.copyRead?.(copyOf, savedBy, copyOfHash);
        const author = original?.named === false ? undefined : read;
        return replace(id, bytes, null, savedBy, author, original?.read === false);
      });
    },

    update(id, definition, updateOptions) {
      const { expectedHash, savedBy, approvalChanges, hides } = updateOptions;
      const { expectedReferences, acceptsUnreadReferences, textUnread = false } = updateOptions;
      const shownHash = shownTo(updateOptions);
      return exclusive(async () => {
        checkIdentifier(id);
        const current = await readExisting(id, expectedHash);
        const text = decodeAgentFile(current);
        const parsed = text === undefined ? undefined : parseAgentFile(id, text);
        if (parsed === undefined || !parsed.ok) {
          throw new AgentFileError(
            'agent-file-unreadable',
            `The file for "${id}" cannot be read as an agent file, so it cannot be updated in place. Delete it and create it again.`,
            parsed?.ok === false ? parsed.problem : undefined,
          );
        }
        // The definition is checked even when it changes nothing: an update never reports a
        // success for a file that would not load.
        const { definition: before } = parsed.file;
        const kept = payerOf(before);
        const worker = workerWriteOf({ approvalChanges, hides }, before);
        const problem = await dependencies.validate(
          id,
          resolveAgentFileDefinition(id, {
            ...definition,
            // A key the update leaves out keeps the file's value, and is checked as the file has it.
            codex: updatedCodex(before.codex, definition.codex),
            ...(definition.compaction === undefined ? { compaction: before.compaction } : {}),
            ...(definition.references === undefined ? { references: before.references } : {}),
            ...(definition.effort === undefined ? { effort: before.effort } : {}),
            ...(definition.skills === undefined ? { skills: before.skills } : {}),
          }),
          before,
          undefined,
          kept,
          worker,
        );
        if (problem !== undefined) refuse(problem);
        const next = serializeUpdatedAgentFile(id, parsed.file, definition);
        if (next === undefined) {
          const read = await readBySaver(id, before, {
            expectedReferences,
            acceptsUnreadReferences,
          });
          // Nothing to write, but a person who may use the Worker has now saved the file as it is
          // (COR-3670): one edited by hand runs once they press Save, though they change nothing. A
          // save by anybody else leaves whoever is recorded.
          const shown = await textRead(id, expectedHash, shownHash);
          if (
            read !== undefined &&
            !worker.byKey &&
            shown &&
            (await dependencies.unchangedSaveNames?.(id, worker.hides)) === true
          ) {
            await dependencies.recordEditor?.(id, expectedHash, savedBy, read);
          }
          return { id, hash: expectedHash, ...warningOf(!shown) };
        }
        const after = await checkWritable(id, next, before, { kept, worker });
        await checkReplaced(approvalChanges, before, after);
        const read = await readBySaver(id, after, { expectedReferences, acceptsUnreadReferences });
        // Judged for the hash the write replaces, so an edit made since refuses the write.
        const unread = textUnread || !(await textRead(id, expectedHash, shownHash));
        return replace(id, next, expectedHash, savedBy, unread ? undefined : read, unread);
      });
    },

    duplicate(id, saveOptions) {
      const { savedBy, approvalChanges, hides } = saveOptions ?? {};
      return exclusive(async () => {
        const { name, bytes, kept } = await duplicateBytes(id, approvalChanges);
        checkIdentifier(name);
        const copy = await checkWritable(name, bytes, undefined, {
          kept,
          worker: workerWriteOf({ approvalChanges, hides }),
        });
        await checkCreated(approvalChanges, name, copy);
        // A plugin's agent that lists documents can't be copied.
        return replace(name, bytes, null, savedBy, [], false);
      });
    },

    addReference(id, name, content, { expectedHash, savedBy, approvalChanges, hides }) {
      return exclusive(async () => {
        checkIdentifier(id);
        const path = referencePath(id, name);
        const bytes = new TextEncoder().encode(content);
        if (bytes.byteLength > AGENT_REFERENCE_SIZE_LIMIT) {
          throw new AgentFileError(
            'reference-too-large',
            `A reference document may be at most ${AGENT_REFERENCE_SIZE_LIMIT} bytes.`,
          );
        }
        if (source.writeSibling === undefined) {
          throw new AgentFileError(
            'agent-file-read-only',
            `The agent file for "${id}" cannot add reference documents.`,
          );
        }
        const current = await readExisting(id, expectedHash);
        const text = decodeAgentFile(current);
        const parsed = text === undefined ? undefined : parseAgentFile(id, text);
        if (parsed === undefined || !parsed.ok) {
          throw new AgentFileError(
            'agent-file-unreadable',
            `The file for "${id}" cannot be read as an agent file.`,
          );
        }
        const before = parsed.file.definition;
        const references = before.references ?? [];
        if (references.includes(path)) {
          throw new AgentFileError(
            'reference-exists',
            `The reference document "${name}" is already listed.`,
          );
        }
        const input = { ...agentFileInputOf(before), references: [...references, path] };
        const next = serializeUpdatedAgentFile(id, parsed.file, input);
        if (next === undefined) throw new Error('expected a changed reference list');
        // Serialization validates the complete definition before any durable sibling exists. The
        // source-dependent validation follows the sibling write, because it must read that file.
        const sibling = await throughSource(() =>
          source.writeSibling!(path, bytes, { definitionId: id }),
        );
        try {
          await checkWritable(id, next, before, {
            kept: payerOf(before),
            worker: workerWriteOf({ approvalChanges, hides }, before),
          });
        } catch (error) {
          await sibling.rollback();
          throw error;
        }

        let confirmed = false;
        try {
          const saved = await dependencies.documentsSavedBy?.(id, savedBy, expectedHash);
          const read = saved && [...saved, { path, digest: hashAgentFileBytes(bytes) }];
          const unread = !(await textRead(id, expectedHash, undefined));
          const result = await replace(id, next, expectedHash, savedBy, read, unread, () => {
            confirmed = true;
          });
          return { ...result, path };
        } catch (error) {
          if (!confirmed) {
            // An interrupted source write can have committed. Never remove a document if the
            // authoritative source already lists it or we cannot read back the outcome.
            const entries = await source.load().catch(() => undefined);
            const persisted = entries?.find((entry) => entry.id === id);
            const persistedText =
              persisted === undefined ? undefined : decodeAgentFile(persisted.bytes);
            const persistedFile =
              persistedText === undefined ? undefined : parseAgentFile(id, persistedText);
            if (
              entries !== undefined &&
              (persisted === undefined ||
                (persistedFile?.ok === true &&
                  !persistedFile.file.definition.references?.includes(path)))
            ) {
              await sibling.rollback();
            }
          }
          throw error;
        }
      });
    },

    delete(id, { expectedHash, dryRun }) {
      return exclusive(async () => {
        checkIdentifier(id);
        if (dryRun === true) {
          // What the source checks before it removes anything: the file is there and holds the
          // hash. An unreadable file is still deletable, so its problem is not a refusal here.
          const entry = await dependencies.read(id);
          if (entry === undefined) {
            throw conflictOf(new SourceConflictError(id, expectedHash, null));
          }
          if (entry.hash !== expectedHash) {
            throw conflictOf(new SourceConflictError(id, expectedHash, entry.hash));
          }
          return { id, hash: expectedHash };
        }
        await dependencies.assertWriteAllowed?.(id);
        const releaseAdmission = await dependencies.admitSourceWrite?.(id);
        try {
          await forgettingEditor(id, () =>
            throughSource(() => source.delete(id, { expectedHash })),
          );
          await dependencies.refresh();
          return { id, hash: expectedHash };
        } finally {
          await releaseAdmission?.();
        }
      });
    },

    publishRenameTarget(from, to, { expectedHash, savedBy, target, textUnread = false }) {
      return exclusive(async () => {
        checkIdentifier(from);
        checkIdentifier(to);
        const bytes =
          target === undefined
            ? await readExisting(from, expectedHash)
            : new TextEncoder().encode(target.text);
        if (target !== undefined && hashAgentFileBytes(bytes) !== target.hash) {
          throw new AgentFileError(
            'agent-file-unreadable',
            `The saved target for "${to}" no longer has its journaled hash.`,
          );
        }
        const parsed = parseAgentFile(to, decodeAgentFile(bytes) ?? '');
        const kept = await payerInFile(from, expectedHash);
        // The change that froze this target judged its Worker, and a rename that edits nothing
        // chooses none. Judged again here, a Worker that went away since would strand the change.
        const worker = { held: parsed.ok ? parsed.file.definition : undefined };
        if (parsed.ok && target !== undefined) {
          await checkWritable(to, bytes, undefined, {
            skipReferences: true,
            referenceDefinitionId: from,
            kept,
            worker,
          });
          await writeRenameReferences(to, parsed.file.definition, target.referenceDocuments, from);
        }
        await checkWritable(to, bytes, undefined, { referenceDefinitionId: from, kept, worker });
        // Who changed the identifier is recorded when the change retires the source.
        return replace(to, bytes, null, savedBy, undefined, textUnread, undefined, true, from);
      });
    },

    prepareRenameTarget(from, to, options) {
      const { expectedHash, inputHash, definition, referenceDocuments, frozen, approvalChanges } =
        options;
      const shownHash = shownTo(options);
      return exclusive(async () => {
        checkIdentifier(from);
        checkIdentifier(to);
        const current = await readExisting(from, expectedHash);
        const text = decodeAgentFile(current);
        const parsed = text === undefined ? undefined : parseAgentFile(from, text);
        if (parsed === undefined || !parsed.ok) {
          throw new AgentFileError(
            'agent-file-unreadable',
            `The file for "${from}" cannot be read as an agent file, so its identifier cannot be changed.`,
            parsed?.ok === false ? parsed.problem : undefined,
          );
        }
        const before = parsed.file.definition;
        const bytes =
          frozen === undefined
            ? (serializeUpdatedAgentFile(to, parsed.file, definition) ?? current)
            : new TextEncoder().encode(frozen.text);
        const next = await checkWritable(to, bytes, before, {
          skipReferences: true,
          kept: payerOf(before),
          worker: workerWriteOf(options, before),
        });
        await checkReplaced(approvalChanges, before, next);
        // What an interrupted change froze was read when it was frozen, and may be published since.
        if (frozen !== undefined) return { target: frozen, read: undefined };
        const file = parseAgentFile(to, decodeAgentFile(bytes) ?? '');
        const read = file.ok
          ? await readBySaver(from, file.file.definition, options, referenceDocuments)
          : undefined;
        return {
          target: {
            hash: hashAgentFileBytes(bytes),
            inputHash,
            text: decodeAgentFile(bytes) ?? '',
            referenceDocuments: [...(referenceDocuments ?? [])],
          },
          read: (await textRead(from, expectedHash, shownHash)) ? read : undefined,
        };
      });
    },

    retireRenameSource(id, { expectedHash }) {
      return exclusive(async () => {
        checkIdentifier(id);
        await forgettingEditor(id, () => throughSource(() => source.delete(id, { expectedHash })));
        await dependencies.refresh();
        return { id, hash: expectedHash };
      });
    },
  };
}
