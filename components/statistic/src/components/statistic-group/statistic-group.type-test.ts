/**
 * Compile-time regression tests for the `StatisticGroup` compound-component namespace.
 * svelte-check processes this file; tsc does not (it excludes .svelte imports).
 *
 * These verify that the `Object.assign` namespace members resolve and stay
 * correctly typed WITHOUT a hand-maintained `as typeof Root & { ... }` cast.
 * If a member is renamed in the `Object.assign` literal, the assignment below
 * stops compiling — surfacing the drift as a type error instead of silently
 * keeping the old declared type.
 */
import type { Component } from 'svelte';

import Statistic from '../statistic/statistic.svelte';
import { StatisticGroup } from './index.ts';

const stat: typeof Statistic = StatisticGroup.Statistic;

StatisticGroup satisfies Component<never>;

void stat;

// `size` takes the two Section-style sizes and nothing else.
type GroupProps = import('./statistic-group.types.ts').StatisticGroupProps;
const display: Pick<GroupProps, 'size'> = { size: 'display' };
const standard: Pick<GroupProps, 'size'> = { size: 'default' };
// @ts-expect-error 'huge' is not a StatisticGroup size
const huge: Pick<GroupProps, 'size'> = { size: 'huge' };

void display;
void standard;
void huge;
