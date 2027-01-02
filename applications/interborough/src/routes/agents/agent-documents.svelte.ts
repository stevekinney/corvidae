/**
 * What the person who saves an agent read of it: its reference documents (COR-3670), and the text of
 * its file where that was changed outside Interborough (COR-3736).
 *
 * A save sends the digest of each document back, and the Bureau refuses it when one isn't the one
 * the person read: they would answer for a text they never saw. So what a page sends only moves on
 * once the page shows the new text. A page takes the documents up with the form it fills
 * ({@link AgentDocuments.take}); after a refused save it reads them again
 * ({@link AgentDocuments.refuse}), shows the ones that changed (`agent-documents-changed.svelte`),
 * and the next save sends those.
 *
 * The file's own text is shown as it was last read where it was changed, and a save then sends the
 * hash of the file it stands in. The hash the save replaces is the form's own, so a form that was filled from
 * another file than the one that is shown is refused, or names nobody.
 */
import type { AgentDetail, AgentDocument, AgentTextChange } from '~/src/lib/agent-definitions.ts';

/** What a page takes up of an agent as it was read. */
type ReadAgent = Pick<AgentDetail, 'referenceDocuments' | 'hash' | 'textChange'>;

/** The documents an agent page holds, and the ones among them the person has to look at. */
export class AgentDocuments {
  #read = $state.raw<readonly AgentDocument[] | undefined>(undefined);
  #file = $state.raw<Pick<ReadAgent, 'hash' | 'textChange'> | undefined>(undefined);
  /** The Bureau's own words for the last refused save, while the page hasn't saved since. */
  refusal = $state<string | null>(null);
  readonly #readAgent: () => Promise<ReadAgent | undefined>;

  /** `readAgent` reads the agent again, for {@link AgentDocuments.refuse}. */
  constructor(readAgent: () => Promise<ReadAgent | undefined>) {
    this.#readAgent = readAgent;
  }

  /** The documents a save sends, or `undefined` while the agent's documents aren't known. */
  get read(): readonly AgentDocument[] | undefined {
    return this.#read;
  }

  /** What a save says was read: the documents, and the file whose changed text the page shows, if any. */
  get shown(): {
    readonly documentsRead: readonly AgentDocument[] | undefined;
    readonly shownHash: string | undefined;
  } {
    const shownHash = this.textChange === null ? undefined : (this.#file?.hash ?? undefined);
    return { documentsRead: this.#read, shownHash };
  }

  /** The documents that aren't as this person last saved the agent with them, or as this page read them. */
  get changed(): readonly AgentDocument[] {
    return (this.#read ?? []).filter((document) => document.changed);
  }

  /** How the file's text was changed outside Interborough, or `null` when there is nothing to read. */
  get textChange(): AgentTextChange | null {
    return this.#file?.textChange ?? null;
  }

  /** Takes up the documents and the text of `detail`, with the form that is filled from it. */
  take(detail: ReadAgent): void {
    this.refusal = null;
    this.#read = detail.referenceDocuments ?? undefined;
    this.#file = detail;
  }

  /**
   * Takes up what a later read says of the documents this page holds: whether each is as this
   * person last saved it. One whose text moved on stays as it was read, so that a save of it is refused and says so.
   */
  refresh(detail: ReadAgent): void {
    if (this.#read === undefined) {
      this.take(detail);
      return;
    }
    this.#file = detail;
    const now = new Map(detail.referenceDocuments?.map((document) => [document.path, document]));
    this.#read = this.#read.map((document) => {
      const later = now.get(document.path);
      if (later?.digest !== document.digest) return document;
      // What a refused save showed stays until the next one, whatever a read says of it meanwhile.
      const changed = later.changed || (this.refusal !== null && document.changed);
      return { ...document, changed };
    });
  }

  /** The agent was saved with the documents and the text as this page holds them. */
  saved(): void {
    this.refusal = null;
    this.#read = this.#read?.map((document) => ({ ...document, changed: false }));
    this.#file = undefined;
  }

  /**
   * A save was refused with `message` because a document had changed: reads them again, and marks each
   * that isn't as this page last read it.
   */
  async refuse(message: string): Promise<void> {
    this.refusal = message;
    const detail = await this.#readAgent();
    if (detail === undefined) return;
    this.#file = detail;
    const earlier = new Map(this.#read?.map((document) => [document.path, document]));
    this.#read = detail.referenceDocuments?.map((document) => {
      const known = earlier.get(document.path);
      const same = known !== undefined && known.digest === document.digest && !known.changed;
      return same ? document : { ...document, changed: true };
    });
  }

  /** Adds the document this page put beside the agent, whose text is `text`. */
  add(path: string, text: string, detail: ReadAgent): void {
    this.#file = detail;
    const added = detail.referenceDocuments?.find((document) => document.path === path);
    // Another text under that name was put there since, and is for the next save to refuse.
    if (added === undefined || added.text !== text) return;
    const others = (this.#read ?? []).filter((document) => document.path !== path);
    this.#read = [...others, { ...added, changed: false }];
  }
}
