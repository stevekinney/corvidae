/**
 * Compile-time regression tests for DropZoneProps: a zone that filters by `accept` must also say
 * what to do with the files it refuses, so a wrong-type drop is never silently dropped.
 * svelte-check processes this file; tsc does not.
 */
import type { DropZoneProps } from './drop-zone.types.ts';

const anything: DropZoneProps = { onFilesAccepted: () => {} };
const filtered: DropZoneProps = {
  onFilesAccepted: () => {},
  accept: 'image/*',
  onReject: () => {},
};
const rejectOnly: DropZoneProps = { onFilesAccepted: () => {}, onReject: () => {} };

// @ts-expect-error - accept without onReject would drop refused files with no word to the person
const acceptWithoutReject: DropZoneProps = { onFilesAccepted: () => {}, accept: 'image/*' };

export { acceptWithoutReject, anything, filtered, rejectOnly };
