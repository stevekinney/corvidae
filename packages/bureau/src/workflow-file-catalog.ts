/**
 * The workflows in a directory of JSON files (COR-1527): loaded, validated, kept current, and
 * written back, with the same rules as the agent files (COR-1524).
 *
 * Every `*.json` file in the directory is a workflow whose identifier is the filename without the
 * extension. Dotfiles, other extensions, and directories are ignored. A file that cannot be used is
 * still listed, with `state: 'invalid'` and a typed {@link WorkflowFileProblem}; it never runs and
 * it never affects another workflow. Loading, watching, and writing go through a workflow source
 * (COR-1702); the scan that evaluates what the source loads is shared with the agent files
 * (`definition-scanner.ts`).
 *
 * @module workflow-file-catalog
 */

import type { RuntimeServices } from '@lostgradient/lifecycle';
import type { DocumentWorkflowHost } from '@lostgradient/weft';

import {
  createDefinitionScanner,
  type DefinitionChange,
  type DefinitionScannerHealth,
} from './definition-scanner';
import { isNamespacedIdentifier } from './namespaced-identifier';
import { ownerOrLocal } from './owner-of-record';
import {
  type DefinitionEntry,
  hashDefinitionBytes,
  SourceConflictError,
  SourceReadOnlyError,
  type WorkflowSource,
} from './sources/definition-source';
import {
  checkWorkflowIdentifier,
  decodeWorkflowFile,
  hashWorkflowFileBytes,
  parseWorkflowFile,
  serializeWorkflowFile,
  WORKFLOW_FILE_SIZE_LIMIT,
  WorkflowFileConflictError,
  type WorkflowFileContents,
  type WorkflowFileDefinition,
  WorkflowFileError,
  type WorkflowFileProblem,
  type WorkflowFileStep,
  type WorkflowFileTrigger,
  workflowVersionOf,
} from './workflow-file';

/** One workflow in {@link WorkflowFileCatalog.list}. */
export interface WorkflowListing {
  readonly id: string;
  readonly state: 'ready' | 'invalid';
  /** The deployment's owner of record. A file has no owner field. */
  readonly owner: string;
  /** The SHA-256 of the file's bytes, when they could be read. */
  readonly hash?: string;
  /** The workflow's `title`, or `null` when the file gives none or is invalid. */
  readonly title: string | null;
  /** What the workflow is for, in a sentence, or `null` when the file gives none or is invalid. */
  readonly description: string | null;
  /** The identifier of the agent that wrote the file, or `null`. */
  readonly agent: string | null;
  readonly paused: boolean;
  /** The JSON Schema an instance's input must satisfy, or `null` when the file declares none or is invalid. */
  readonly inputSchema: Readonly<Record<string, unknown>> | null;
  /** The JSON Schema an instance's result must satisfy, or `null` when the file declares none or is invalid. */
  readonly outputSchema: Readonly<Record<string, unknown>> | null;
  /** The name of what an instance produces (COR-2424), or `null` when the file gives none or is invalid. */
  readonly outputName: string | null;
  /** The `kind` of the file's trigger, for a ready file, and `null` for an invalid one. */
  readonly triggerKind: string | null;
  /**
   * The file's trigger as written (`kind` and the keys of that kind, a schedule's `timezone`,
   * `catchUp`, `name`, and `input` included), for a ready file. An invalid file's detail may
   * still identify a readable schedule or signal without its operational data.
   */
  readonly trigger: WorkflowFileTrigger | null;
  /** The file's steps as written (`title` and `review` included), for a ready file, else `null`. */
  readonly steps: readonly WorkflowFileStep[] | null;
  /** Weft's `workflowVersion` of the document, for a ready file. */
  readonly version?: string;
  /** Why an `invalid` file cannot run. */
  readonly problem?: WorkflowFileProblem;
}

/** A ready file as the runtime needs it. */
export interface ReadyWorkflowFile extends WorkflowFileContents {
  readonly id: string;
  readonly hash: string;
  readonly version: string;
}

/** What a successful write reports: the identifier and the hash of the file now on disk. */
export interface WorkflowFileWriteResult {
  readonly id: string;
  readonly hash: string;
}

/** What a write may ask to be told about. */
export interface WorkflowWriteObserver {
  /**
   * Called with the hash of the bytes this write puts on disk, before they are written and again
   * when the source returns. The directory watcher can read the bytes back and report them before
   * the source returns, so the first call is what lets the observer know which bytes a write made
   * before a change arrives for them (COR-1890, COR-2380).
   */
  readonly onWritten?: ((hash: string) => void) | undefined;
  /**
   * Called with what the file holds now, when that can be read as a workflow, and with what the
   * write makes of it, once the write is known to be of the file its caller read. The write waits
   * for it and is not made when it rejects. It resolves how to undo what it did, which is called
   * when the source then refuses the write.
   */
  readonly beforeWrite?:
    | ((change: {
        readonly before: WorkflowFileContents | undefined;
        readonly after: WorkflowFileContents;
      }) => Promise<() => Promise<void>>)
    | undefined;
}

export interface WorkflowFileCatalogOptions {
  /** Where the workflow files come from and are written back to. */
  readonly source: WorkflowSource;
  readonly host: DocumentWorkflowHost;
  /** Whether `id` names a workflow the engine already has from code; a file may not take it. */
  readonly isCodeWorkflow: (id: string) => boolean;
  readonly runtime: RuntimeServices;
  /** Where watcher and scan failures are reported. */
  readonly diagnose: (message: string, cause: unknown) => void;
  /** Called after every rescan, whether or not it found a change. */
  readonly afterScan?: (() => void) | undefined;
}

export interface WorkflowFileCatalog {
  /** Every file in the directory that is a workflow file, ready or invalid, by identifier. */
  readonly list: () => readonly WorkflowListing[];
  /** The file for an identifier whose state is `ready`. */
  readonly find: (id: string) => ReadyWorkflowFile | undefined;
  /** The file's text and hash, or `undefined` when there is no such file. */
  readonly read: (
    id: string,
  ) => Promise<{ readonly hash: string; readonly text: string } | undefined>;
  /** The file's bytes as text, including a file that does not parse as a workflow. */
  readonly readRaw: (
    id: string,
  ) => Promise<{ readonly hash: string; readonly text: string } | undefined>;
  /** A single source snapshot of the listing and file text, for a coherent read. */
  readonly readSnapshot: (id: string) => Promise<
    | {
        readonly listing: WorkflowListing;
        readonly text?: string;
        readonly file?: ReadyWorkflowFile;
      }
    | undefined
  >;
  readonly create: (
    id: string,
    definition: WorkflowFileDefinition,
    options?: WorkflowWriteObserver,
  ) => Promise<WorkflowFileWriteResult>;
  readonly update: (
    id: string,
    definition: WorkflowFileDefinition,
    options: { readonly expectedHash: string } & WorkflowWriteObserver,
  ) => Promise<WorkflowFileWriteResult>;
  /** Validate a definition with the same parser and conflict checks as a write, without writing. */
  readonly validate: (
    id: string,
    definition: WorkflowFileDefinition,
    expectedHash?: string,
  ) => Promise<{ readonly id: string; readonly hash: string }>;
  /** Set `paused` in the file. A file that already has that value is left untouched. */
  readonly setPaused: (
    id: string,
    paused: boolean,
    options: { readonly expectedHash: string } & WorkflowWriteObserver,
  ) => Promise<WorkflowFileWriteResult>;
  /**
   * Delete the file, if it still hashes to `expectedHash`. With `dryRun` it makes the same checks
   * (the identifier, the file's presence and its hash) and so refuses as the real call refuses,
   * then removes nothing and resolves as the real call does.
   */
  readonly delete: (
    id: string,
    options: { readonly expectedHash: string; readonly dryRun?: boolean | undefined },
  ) => Promise<WorkflowFileWriteResult>;
  /** Rescan the directory; resolves once the catalog reflects it. */
  readonly refresh: () => Promise<void>;
  /** When the directory was last scanned and the message of that scan's error (COR-1731). */
  readonly health: () => DefinitionScannerHealth;
  /** Called after every rescan that added, changed, or removed a workflow. Returns its unsubscribe. */
  readonly onChange: (listener: (change: DefinitionChange) => void) => () => void;
  /** Stop watching and wait for a scan in flight. */
  readonly close: () => Promise<void>;
}

interface WorkflowEntry {
  readonly id: string;
  readonly hash: string | undefined;
  readonly revision: number;
  readonly file?: ReadyWorkflowFile;
  readonly problem?: WorkflowFileProblem;
  readonly readableTrigger?: WorkflowFileTrigger;
}

function sourceProblem(problem: {
  readonly code: 'file-too-large' | 'unreadable';
  readonly message: string;
  readonly size?: number;
}): WorkflowFileProblem {
  return problem.code === 'file-too-large'
    ? {
        code: 'file-too-large',
        message: `The file is ${problem.size ?? 0} bytes; a workflow file may be at most ${WORKFLOW_FILE_SIZE_LIMIT}.`,
      }
    : {
        code: 'unreadable',
        message: `The file could not be read: ${problem.message}`,
      };
}

function refuse(problem: WorkflowFileProblem): never {
  throw new WorkflowFileError(problem.code, problem.message, problem);
}

export function createWorkflowFileCatalog(
  options: WorkflowFileCatalogOptions,
): WorkflowFileCatalog {
  const { source, host } = options;
  const owner = ownerOrLocal(undefined);

  function evaluate(
    id: string,
    bytes: Uint8Array,
    hash: string,
    revision: number,
    plugin: string | undefined,
  ): WorkflowEntry {
    const invalid = (problem: WorkflowFileProblem): WorkflowEntry => ({
      id,
      hash,
      revision,
      problem,
    });
    const text = decodeWorkflowFile(bytes);
    if (text === undefined) {
      return invalid({ code: 'not-utf8', message: 'The file is not valid UTF-8.' });
    }
    const parsed = parseWorkflowFile(id, text, host, plugin);
    if (!parsed.ok) {
      return {
        ...invalid(parsed.problem),
        ...(parsed.readableTrigger === undefined
          ? {}
          : { readableTrigger: parsed.readableTrigger }),
      };
    }
    if (options.isCodeWorkflow(id)) {
      return invalid({
        code: 'shadows-code-workflow',
        message: `"${id}" is the name of a code-defined workflow, so a file cannot be that workflow.`,
      });
    }
    return {
      id,
      hash,
      revision,
      file: { ...parsed.file, id, hash, version: workflowVersionOf(parsed.file.document) },
    };
  }

  const watched = createDefinitionScanner<WorkflowEntry>({
    source,
    label: 'workflow directory',
    runtime: options.runtime,
    diagnose: options.diagnose,
    ...(options.afterScan === undefined ? {} : { afterScan: options.afterScan }),
    revision: () => 0,
    evaluate,
    tooLarge: (id, size, revision) => ({
      id,
      hash: undefined,
      revision,
      problem: sourceProblem({ code: 'file-too-large', message: '', size }),
    }),
    unreadable: (id, error, revision) => ({
      id,
      hash: undefined,
      revision,
      problem: sourceProblem({
        code: 'unreadable',
        message: error instanceof Error ? error.message : String(error),
      }),
    }),
    sameSignature: (before, after) =>
      before.hash === after.hash && before.problem?.code === after.problem?.code,
    isRejected: (entry) => entry.problem !== undefined,
  });

  let tail: Promise<unknown> = Promise.resolve();
  /** Run `work` after every earlier write has settled: writes are serialized in this process. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work, work);
    tail = result.catch(() => undefined);
    return result;
  }

  /** The error for a source that found the file in a state the caller did not expect. */
  function conflictOf(error: SourceConflictError): WorkflowFileError {
    const { id, expectedHash, actualHash } = error;
    if (actualHash === null) {
      return new WorkflowFileError(
        'workflow-file-not-found',
        `There is no workflow file for "${id}".`,
      );
    }
    return expectedHash === null
      ? new WorkflowFileConflictError(
          'workflow-file-exists',
          `A workflow file for "${id}" already exists.`,
          actualHash,
        )
      : new WorkflowFileConflictError(
          'workflow-file-changed',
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

  /** The refusal of a write to a workflow a plugin's read-only layer holds (COR-1873). */
  function readOnly(id: string, plugin: string): WorkflowFileError {
    return new WorkflowFileError(
      'workflow-file-read-only',
      new SourceReadOnlyError(id, plugin).message,
    );
  }

  /** The definition as the source holds it now, read from the source and not from the last scan. */
  async function readFresh(id: string): Promise<DefinitionEntry | undefined> {
    const entries = await source.load();
    return entries.find((candidate) => candidate.id === id);
  }

  /** The file's bytes, which must still hold `expectedHash`. */
  async function readExisting(
    id: string,
    expectedHash: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly hash: string }> {
    const entry = await readFresh(id);
    if (entry === undefined) throw conflictOf(new SourceConflictError(id, expectedHash, null));
    if (entry.problem !== undefined) {
      throw new WorkflowFileError(
        entry.problem.code,
        `The file for "${id}" cannot be read: ${entry.problem.message}`,
      );
    }
    if (entry.hash !== expectedHash) {
      throw conflictOf(new SourceConflictError(id, expectedHash, entry.hash));
    }
    return { bytes: entry.bytes, hash: entry.hash };
  }

  function checkIdentifier(id: string): void {
    // A plugin's workflow is never written, whether or not the plugin is loaded (COR-1873).
    if (isNamespacedIdentifier(id)) throw readOnly(id, id.slice(0, id.indexOf(':')));
    const problem = checkWorkflowIdentifier(id);
    if (problem !== undefined) refuse(problem);
  }

  /** The bytes of `definition` as the workflow `id`, refusing any that would not load. */
  function bytesFor(id: string, definition: WorkflowFileDefinition): Uint8Array {
    const bytes = new TextEncoder().encode(serializeWorkflowFile(id, definition));
    if (bytes.length > WORKFLOW_FILE_SIZE_LIMIT) {
      refuse({
        code: 'file-too-large',
        message: `A workflow file may be at most ${WORKFLOW_FILE_SIZE_LIMIT} bytes.`,
      });
    }
    const parsed = parseWorkflowFile(id, new TextDecoder().decode(bytes), host);
    if (!parsed.ok) refuse(parsed.problem);
    if (options.isCodeWorkflow(id)) {
      refuse({
        code: 'shadows-code-workflow',
        message: `"${id}" is the name of a code-defined workflow, so a file cannot be that workflow.`,
      });
    }
    return bytes;
  }

  /** Calls `beforeWrite` for a write of `bytes`, once the file still is what `expectedHash` says. */
  async function prepared(
    id: string,
    bytes: Uint8Array,
    expectedHash: string | null,
    beforeWrite: WorkflowWriteObserver['beforeWrite'],
  ): Promise<(() => Promise<void>) | undefined> {
    if (beforeWrite === undefined) return undefined;
    const contentsOf = (held: Uint8Array): WorkflowFileContents | undefined => {
      const text = decodeWorkflowFile(held);
      const parsed = text === undefined ? undefined : parseWorkflowFile(id, text, host);
      return parsed?.ok === true ? parsed.file : undefined;
    };
    let before: WorkflowFileContents | undefined;
    if (expectedHash === null) {
      const current = await readFresh(id);
      if (current !== undefined) throw conflictOf(new SourceConflictError(id, null, current.hash));
    } else {
      const current = await readExisting(id, expectedHash);
      before = contentsOf(current.bytes);
    }
    const after = contentsOf(bytes);
    // `bytesFor` refuses bytes that do not read as a workflow.
    return after === undefined ? undefined : beforeWrite({ before, after });
  }

  /** Write `bytes` as the file `id`: a create for `expectedHash: null`, else a replace. */
  async function write(
    id: string,
    bytes: Uint8Array,
    expectedHash: string | null,
    observer?: WorkflowWriteObserver,
  ): Promise<WorkflowFileWriteResult> {
    const undo = await prepared(id, bytes, expectedHash, observer?.beforeWrite);
    // The directory watcher scans on its own: once the bytes are in place it can read them back and
    // report the change before `source.write` resolves here. So the observer hears the hash first,
    // and again with the one the source returns (the same hash for a source that stores the bytes
    // as given). A write that then fails leaves a hash no file holds, which names nothing.
    observer?.onWritten?.(hashDefinitionBytes(bytes));
    const written = await throughSource(async () => {
      try {
        return await source.write(id, bytes, { expectedHash });
      } catch (error) {
        // Only a refusal says that nothing was written. After another failure the file may hold it.
        if (error instanceof SourceConflictError || error instanceof SourceReadOnlyError) {
          await undo?.().catch((cause: unknown) =>
            options.diagnose(`Could not undo what a refused write of "${id}" recorded.`, cause),
          );
        }
        throw error;
      }
    });
    observer?.onWritten?.(written.hash);
    await watched.reload();
    return { id, hash: written.hash };
  }

  function listingOf(entry: WorkflowEntry): WorkflowListing {
    const ready = entry.file !== undefined;
    return {
      id: entry.id,
      state: ready ? 'ready' : 'invalid',
      owner,
      title: entry.file?.title ?? null,
      description: entry.file?.description ?? null,
      agent: entry.file?.agent ?? null,
      paused: entry.file?.paused ?? false,
      inputSchema: entry.file?.inputSchema ?? null,
      outputSchema: entry.file?.outputSchema ?? null,
      outputName: entry.file?.outputName ?? null,
      triggerKind: entry.file?.document.trigger.kind ?? null,
      trigger: entry.file?.trigger ?? null,
      steps: entry.file?.steps ?? null,
      ...(entry.hash === undefined ? {} : { hash: entry.hash }),
      ...(entry.file === undefined ? {} : { version: entry.file.version }),
      ...(entry.problem === undefined ? {} : { problem: entry.problem }),
    };
  }

  return {
    list() {
      return [...watched.entries().values()]
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .map(listingOf);
    },

    find: (id) => watched.entries().get(id)?.file,

    async read(id) {
      // A plugin's workflow can be read, only not written.
      if (!isNamespacedIdentifier(id)) checkIdentifier(id);
      const entry = await readFresh(id);
      if (entry === undefined) return undefined;
      if (entry.problem !== undefined) {
        throw new WorkflowFileError(
          entry.problem.code,
          `The file for "${id}" cannot be read: ${entry.problem.message}`,
        );
      }
      const text = decodeWorkflowFile(entry.bytes);
      if (text === undefined) {
        throw new WorkflowFileError('not-utf8', `The file for "${id}" is not valid UTF-8.`);
      }
      return { hash: entry.hash, text };
    },

    async readRaw(id) {
      if (!isNamespacedIdentifier(id)) checkIdentifier(id);
      const entry = await readFresh(id);
      if (entry === undefined) return undefined;
      const text = decodeWorkflowFile(entry.bytes);
      if (text === undefined) {
        throw new WorkflowFileError('not-utf8', `The file for "${id}" is not valid UTF-8.`);
      }
      return { hash: entry.hash, text };
    },

    async readSnapshot(id) {
      const entry = await readFresh(id);
      if (entry === undefined) return undefined;
      const evaluated: WorkflowEntry =
        entry.problem === undefined
          ? evaluate(id, entry.bytes, entry.hash, 0, entry.plugin)
          : {
              id,
              hash: undefined,
              revision: 0,
              problem: sourceProblem(entry.problem),
            };
      const text = entry.problem === undefined ? decodeWorkflowFile(entry.bytes) : undefined;
      const listing = listingOf(evaluated);
      return {
        listing:
          evaluated.readableTrigger === undefined
            ? listing
            : { ...listing, trigger: evaluated.readableTrigger },
        ...(text === undefined ? {} : { text }),
        ...(evaluated.file === undefined ? {} : { file: evaluated.file }),
      };
    },

    create(id, definition, observer) {
      return exclusive(async () => {
        checkIdentifier(id);
        return write(id, bytesFor(id, definition), null, observer);
      });
    },

    update(id, definition, { expectedHash, onWritten, beforeWrite }) {
      return exclusive(async () => {
        checkIdentifier(id);
        const bytes = bytesFor(id, definition);
        const current = await readExisting(id, expectedHash);
        // An update that changes nothing writes nothing.
        if (hashWorkflowFileBytes(bytes) === current.hash) return { id, hash: current.hash };
        return write(id, bytes, expectedHash, { onWritten, beforeWrite });
      });
    },

    validate(id, definition, expectedHash) {
      return exclusive(async () => {
        checkIdentifier(id);
        const bytes = bytesFor(id, definition);
        if (expectedHash === undefined) {
          const current = await readFresh(id);
          if (current !== undefined)
            throw conflictOf(new SourceConflictError(id, null, current.hash));
          return { id, hash: hashWorkflowFileBytes(bytes) };
        }
        await readExisting(id, expectedHash);
        return { id, hash: hashWorkflowFileBytes(bytes) };
      });
    },

    setPaused(id, paused, { expectedHash, onWritten, beforeWrite }) {
      return exclusive(async () => {
        checkIdentifier(id);
        const current = await readExisting(id, expectedHash);
        const text = decodeWorkflowFile(current.bytes);
        const parsed = text === undefined ? undefined : parseWorkflowFile(id, text, host);
        if (parsed === undefined || !parsed.ok) {
          throw new WorkflowFileError(
            'invalid-document',
            `The file for "${id}" cannot be read as a workflow file, so it cannot be ${paused ? 'paused' : 'resumed'} in place. Fix it or delete it.`,
            parsed?.ok === false ? parsed.problem : undefined,
          );
        }
        if (parsed.file.paused === paused) return { id, hash: current.hash };
        const bytes = bytesFor(id, {
          ...(parsed.file.title === null ? {} : { title: parsed.file.title }),
          ...(parsed.file.description === null ? {} : { description: parsed.file.description }),
          ...(parsed.file.agent === null ? {} : { agent: parsed.file.agent }),
          paused,
          // Pausing changes nothing else in the file: schemas, titles, and the trigger as written.
          ...(parsed.file.inputSchema === null ? {} : { inputSchema: parsed.file.inputSchema }),
          ...(parsed.file.outputSchema === null ? {} : { outputSchema: parsed.file.outputSchema }),
          ...(parsed.file.outputName === null ? {} : { outputName: parsed.file.outputName }),
          trigger: parsed.file.trigger,
          steps: parsed.file.steps,
        });
        return write(id, bytes, expectedHash, { onWritten, beforeWrite });
      });
    },

    delete(id, { expectedHash, dryRun }) {
      return exclusive(async () => {
        checkIdentifier(id);
        if (dryRun === true) {
          // What the source checks before it removes anything: the file is there and holds the
          // hash. An unreadable file is still deletable, so its problem is not a refusal here.
          const entry = await readFresh(id);
          if (entry === undefined) {
            throw conflictOf(new SourceConflictError(id, expectedHash, null));
          }
          if (entry.hash !== expectedHash) {
            throw conflictOf(new SourceConflictError(id, expectedHash, entry.hash));
          }
          return { id, hash: expectedHash };
        }
        await throughSource(() => source.delete(id, { expectedHash }));
        await watched.reload();
        return { id, hash: expectedHash };
      });
    },

    refresh: watched.refresh,
    health: watched.health,
    onChange: watched.onChange,
    close: watched.close,
  };
}
