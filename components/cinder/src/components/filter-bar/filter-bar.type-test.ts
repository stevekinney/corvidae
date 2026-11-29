/**
 * Compile-time regression tests for FilterBarProps: a bar that is given segments names them with
 * `segmentsLabel`, and a bar that is given none takes no label. There is no default name, because
 * what the segments choose differs by page. svelte-check processes this file; tsc does not (it
 * excludes .svelte imports).
 */
import type { FilterBarProps, FilterSegment } from './filter-bar.types.ts';

declare const segments: readonly FilterSegment[];
declare const maybeSegments: readonly FilterSegment[] | undefined;
declare const label: string;

const named: FilterBarProps = { segments, segmentsLabel: 'Show' };
const neither: FilterBarProps = {};
const emptyNamed: FilterBarProps = { segments: [], segmentsLabel: 'Show' };

// @ts-expect-error - segments need a label
const withoutLabel: FilterBarProps = { segments };
// @ts-expect-error - an empty array is still segments, so it needs a label
const emptyWithoutLabel: FilterBarProps = { segments: [] };
// @ts-expect-error - a label names segments, so it needs segments
const labelWithoutSegments: FilterBarProps = { segmentsLabel: label };
// @ts-expect-error - a value that may be undefined is not narrowed by a label that is always set
const optionalSegments: FilterBarProps = { segments: maybeSegments, segmentsLabel: label };

// A caller that may have no segments passes both props conditionally, or narrows first.
const narrowed: FilterBarProps =
  maybeSegments === undefined ? {} : { segments: maybeSegments, segmentsLabel: label };

void named;
void neither;
void emptyNamed;
void withoutLabel;
void emptyWithoutLabel;
void labelWithoutSegments;
void optionalSegments;
void narrowed;
