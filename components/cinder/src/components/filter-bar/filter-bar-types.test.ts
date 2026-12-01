import { expectTypeOf, test } from 'bun:test';

import type { FilterBarProps, FilterSegment } from './filter-bar.types.ts';

type Accepts<Props> = Props extends FilterBarProps ? true : false;
type Segments = readonly FilterSegment[];

test('requires a label exactly when segments are provided', () => {
  expectTypeOf<Accepts<{ segments: Segments; segmentsLabel: string }>>().toEqualTypeOf<true>();
  expectTypeOf<Accepts<Record<never, never>>>().toEqualTypeOf<true>();
  expectTypeOf<Accepts<{ segments: []; segmentsLabel: string }>>().toEqualTypeOf<true>();

  expectTypeOf<Accepts<{ segments: Segments }>>().toEqualTypeOf<false>();
  expectTypeOf<Accepts<{ segments: [] }>>().toEqualTypeOf<false>();
  expectTypeOf<Accepts<{ segmentsLabel: string }>>().toEqualTypeOf<false>();
  expectTypeOf<
    Accepts<{ segments: Segments | undefined; segmentsLabel: string }>
  >().toEqualTypeOf<false>();
});
