/**
 * Keeps a waiting approval placed under the chat header while the header or transcript changes size.
 *
 * The chat's header is laid over the top of the transcript, and its title and status arrive after
 * the chat opens, so the header is taller when it settles than when the approval was first placed.
 * While arrival placement is in force, a change in either box places the approval again. The
 * transcript can shrink while the header stays the same height, such as when a phone rotates.
 *
 * The placement ends when the person takes the transcript: at their first input there (Chat's
 * `APPROVAL_PLACEMENT_RELEASE_INPUTS`: a wheel turn, a touch, a press, a key), or when Chat's own
 * arrival placement hears them take it, which includes a scroll neither placement made once the
 * arrival has settled. The two share one release (`releaseApprovalPlacement`), so a transcript the
 * person took is not placed again by either, and a later `placed` for the same approvals holds
 * nothing (COR-3110). This placement's own scrolling and the transcript's pin to its end are
 * programmatic and never end it, and focus is no gate.
 */
import {
  APPROVAL_PLACEMENT_RELEASE_INPUTS,
  approvalPlacementReleased,
  releaseApprovalPlacement,
} from '@lostgradient/chat';

export type ApprovalPlacement = {
  /** The approval was placed in `transcript`: observe its size until the person scrolls. */
  placed: (transcript: HTMLElement) => void;
  /** The header's height changed. */
  headerChanged: () => void;
  /** Ends the placement and removes its listeners. */
  release: () => void;
};

/**
 * @param place - Places the approval again, against the boxes as they are now.
 * @param hold - Says the placement holds a transcript, and returns what lets go of it: Chat's
 *   `holdApprovalPlacement`, so the transcript's own pin stands aside while this placement rests
 *   it, and the card is never carried past its place and brought back from the other side. It is
 *   given what places the approval again, which Chat's pin calls whenever the transcript's box or
 *   a row's changes (this placement watches only the transcript's box and the header), and what
 *   ends this placement when the person took the transcript from Chat's.
 */
export function createApprovalPlacement(
  place: () => void,
  hold?: (transcript: HTMLElement, placeAgain: () => void, released: () => void) => () => void,
): ApprovalPlacement {
  let transcript: HTMLElement | undefined;
  let controller: AbortController | undefined;
  let observer: ResizeObserver | undefined;
  let letGo: (() => void) | undefined;

  const release = (): void => {
    observer?.disconnect();
    observer = undefined;
    controller?.abort();
    controller = undefined;
    transcript = undefined;
    letGo?.();
    letGo = undefined;
  };

  const placeAgain = (): void => {
    if (transcript?.isConnected === true) place();
  };

  // The person took the transcript: every placement of it lets go, this one included.
  const taken = (): void => {
    if (transcript !== undefined) releaseApprovalPlacement(transcript);
    release();
  };

  return {
    placed(next) {
      if (transcript === next) return;
      release();
      if (approvalPlacementReleased(next)) return;
      transcript = next;
      letGo = hold?.(next, placeAgain, release);
      controller = new AbortController();
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => {
          if (transcript === next) placeAgain();
        });
        observer.observe(next);
      }
      for (const type of APPROVAL_PLACEMENT_RELEASE_INPUTS) {
        next.addEventListener(type, taken, { passive: true, signal: controller.signal });
      }
    },
    headerChanged: placeAgain,
    release,
  };
}
