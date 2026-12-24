// Type tests (COR-3466): `typecheck` fails here when a combination below starts or stops
// type-checking. Each rejected mix adds one key to a literal that compiles on its own.
import { expect, test } from 'bun:test';

import type { PaginationProps } from './pagination.types.ts';

const call = (): void => {};
const numbered = { totalPages: 3, buildHref: (page: number) => `/page/${page}` };
const previous = { previousHref: '/a' };
const next = { nextHref: '/b' };
const { buildHref } = numbered;

const accepted: PaginationProps[] = [
  numbered,
  { ...numbered, currentPage: 2, totalCount: 30, countLabel: (count) => `${count} posts` },
  previous,
  next,
  { previousHref: undefined, nextHref: undefined },
  { ...previous, ...next, currentPage: 2, totalPages: 3 },
  { ...next, totalCount: 30, countLabel: (count) => `${count} runs` },
  { totalPages: 3, hasPreviousPage: true, hasNextPage: true, onPrevious: call, onNext: call },
  // In button mode each prop is optional, so each stands alone.
  {},
  { totalPages: 3 },
  { hasPreviousPage: true },
  { hasNextPage: true },
  { onPrevious: call },
  { onNext: call },
  { totalPages: 3, onCurrentPageChange: (page) => void page },
];

// @ts-expect-error totalPages is a number.
const textTotal: PaginationProps = { totalPages: '3' };
// @ts-expect-error hasPreviousPage is a boolean.
const textHasPrevious: PaginationProps = { hasPreviousPage: 'yes' };
// @ts-expect-error hasNextPage is a boolean.
const textHasNext: PaginationProps = { hasNextPage: 'yes' };
// @ts-expect-error onPrevious is a function.
const textPreviousCall: PaginationProps = { onPrevious: 'yes' };
// @ts-expect-error onNext is a function.
const textNextCall: PaginationProps = { onNext: 'yes' };

// @ts-expect-error page links take no onPrevious.
const numberedPreviousCall: PaginationProps = { ...numbered, onPrevious: call };
// @ts-expect-error page links take no onNext.
const numberedNextCall: PaginationProps = { ...numbered, onNext: call };
// @ts-expect-error page links take no hasPreviousPage.
const numberedHasPrevious: PaginationProps = { ...numbered, hasPreviousPage: true };
// @ts-expect-error page links take no hasNextPage.
const numberedHasNext: PaginationProps = { ...numbered, hasNextPage: true };

// @ts-expect-error page links take no onCurrentPageChange.
const numberedPageChange: PaginationProps = { ...numbered, onCurrentPageChange: call };

// @ts-expect-error a previous cursor link takes no onPrevious.
const previousPreviousCall: PaginationProps = { ...previous, onPrevious: call };
// @ts-expect-error a previous cursor link takes no onNext.
const previousNextCall: PaginationProps = { ...previous, onNext: call };
// @ts-expect-error a previous cursor link takes no hasPreviousPage.
const previousHasPrevious: PaginationProps = { ...previous, hasPreviousPage: true };
// @ts-expect-error a previous cursor link takes no hasNextPage.
const previousHasNext: PaginationProps = { ...previous, hasNextPage: true };

// @ts-expect-error a previous cursor link takes no onCurrentPageChange.
const previousPageChange: PaginationProps = { ...previous, onCurrentPageChange: call };

// @ts-expect-error a next cursor link takes no onPrevious.
const nextPreviousCall: PaginationProps = { ...next, onPrevious: call };
// @ts-expect-error a next cursor link takes no onNext.
const nextNextCall: PaginationProps = { ...next, onNext: call };
// @ts-expect-error a next cursor link takes no hasPreviousPage.
const nextHasPrevious: PaginationProps = { ...next, hasPreviousPage: true };
// @ts-expect-error a next cursor link takes no hasNextPage.
const nextHasNext: PaginationProps = { ...next, hasNextPage: true };

// @ts-expect-error a next cursor link takes no onCurrentPageChange.
const nextPageChange: PaginationProps = { ...next, onCurrentPageChange: call };

// @ts-expect-error a cursor link with no URL is still a cursor link, so it takes no hasNextPage.
const emptyPreviousHasNext: PaginationProps = { previousHref: undefined, hasNextPage: true };
// @ts-expect-error a cursor link with no URL is still a cursor link, so it takes no hasPreviousPage.
const emptyNextHasPrevious: PaginationProps = { nextHref: undefined, hasPreviousPage: true };

// @ts-expect-error page links and a previous cursor link are different modes.
const numberedAndPrevious: PaginationProps = { ...numbered, ...previous };
// @ts-expect-error page links and a next cursor link are different modes.
const numberedAndNext: PaginationProps = { ...numbered, ...next };
// @ts-expect-error page links need totalPages.
const numberedWithoutTotal: PaginationProps = { buildHref };

test('Pagination modes are mutually exclusive', () => {
  expect(accepted).toHaveLength(15);
  expect([
    textTotal,
    textHasPrevious,
    textHasNext,
    textPreviousCall,
    textNextCall,
    numberedPreviousCall,
    numberedNextCall,
    numberedHasPrevious,
    numberedHasNext,
    previousPreviousCall,
    previousNextCall,
    previousHasPrevious,
    previousHasNext,
    nextPreviousCall,
    nextNextCall,
    nextHasPrevious,
    nextHasNext,
    emptyPreviousHasNext,
    emptyNextHasPrevious,
    numberedAndPrevious,
    numberedAndNext,
    numberedWithoutTotal,
    numberedPageChange,
    previousPageChange,
    nextPageChange,
  ]).toHaveLength(25);
});
