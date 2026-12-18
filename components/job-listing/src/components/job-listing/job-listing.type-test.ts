/**
 * Compile-time regression tests for JobListingProps.
 * svelte-check processes this file; tsc does not.
 */
import type { JobListingProps } from './job-listing.types.ts';

const itemsAccepted: JobListingProps = {
  items: [{ id: 'designer', title: 'Product designer', href: '/careers/designer' }],
};

// @ts-expect-error - an item needs an id, a title and an href
const itemIncomplete: JobListingProps = { items: [{ id: 'designer', title: 'Product designer' }] };

// @ts-expect-error - groupBy accepts only none or department
const groupByRejected: JobListingProps = { items: [], groupBy: 'location' };

void itemsAccepted;
void itemIncomplete;
void groupByRejected;
