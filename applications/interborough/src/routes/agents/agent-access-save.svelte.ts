/**
 * How the Access tab sends one save (COR-3748). A save names the agent's content by its hash and the
 * revision beside it, and the Bureau refuses one whose revision is no longer the current one. The
 * revision also rises when the content the person sees is the same, as it does when a reference
 * document is edited. Then the tab reads the revision again and sends the same change once more, and
 * only once. A refusal that names other content is the person's to see.
 *
 * It sends again only for a person who is still there: not once the page was left, though the browser
 * keeps a page it may show again.
 */
import { agentFaultOf } from '~/src/lib/agent-definitions.ts';

/** An agent as it is now: its hash and the revision beside it. */
export interface AgentStanding {
  readonly hash: string | null;
  readonly revision: number | null | undefined;
}

/** One save, as the tab gives it. */
export interface AccessSave<Result> {
  /** The hash the tab holds, which every attempt names. */
  readonly expectedHash: string;
  /** The revision the tab holds, which the first attempt names. */
  readonly revision: number | null | undefined;
  /** Sends the save, naming `revision`. */
  readonly send: (revision: number | null | undefined) => Promise<Result>;
  /** Reads the agent as it is now. */
  readonly read: () => Promise<AgentStanding>;
}

/** Sends the saves of one Access tab. */
export class AccessSaves {
  #reading = $state(0);

  /**
   * Whether a save was refused for its revision alone and isn't sent again yet, so that leaving the
   * page now would lose it.
   */
  get waitsToSend(): boolean {
    return this.#reading > 0;
  }

  /** Sends `save`, and once more when it was refused for its revision alone. */
  async send<Result>(save: AccessSave<Result>): Promise<Result> {
    const { expectedHash, revision, send, read } = save;
    let pageLeft = false;
    const leave = (): void => {
      pageLeft = true;
    };
    window.addEventListener('pagehide', leave);
    try {
      return await send(revision);
    } catch (error) {
      const fault = agentFaultOf(error);
      const sameContent = fault.kind === 'stale' && fault.currentHash === expectedHash;
      if (revision === undefined || !sameContent || pageLeft) throw error;
      const now = await this.#readAgain(read);
      if (now?.hash !== expectedHash || now.revision === undefined || pageLeft) throw error;
      return await send(now.revision);
    } finally {
      window.removeEventListener('pagehide', leave);
    }
  }

  /** The agent as it is now, or `undefined` when it can't be read. */
  async #readAgain(read: () => Promise<AgentStanding>): Promise<AgentStanding | undefined> {
    this.#reading += 1;
    try {
      return await read();
    } catch {
      return undefined;
    } finally {
      this.#reading -= 1;
    }
  }
}
