import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';

setupHappyDom();
const { render, fireEvent } = await import('@testing-library/svelte');
const { default: RoutingDiagram } = await import('./routing-diagram.svelte');

const path = {
  id: 'chain',
  label: 'Stages',
  input: 'Input',
  output: 'Output',
  nodes: [
    { id: 'early', name: 'Echo', marker: 'A' },
    { id: 'late', name: 'Echo', marker: 'B' },
  ],
};

describe('RoutingDiagram', () => {
  test('names repeat stages and returns the selected stage and route across paths', async () => {
    const selected: string[][] = [];
    const { getByRole } = render(RoutingDiagram, {
      paths: [path, { ...path, id: 'monitor', label: 'Monitor', parallel: true }],
      onNodeSelect: (nodeId: string, pathId: string) => selected.push([nodeId, pathId]),
    });
    const monitor = getByRole('group', { name: 'Monitor' });
    await fireEvent.click(monitor.querySelectorAll('button')[1]!);
    expect(selected).toEqual([['late', 'monitor']]);
    expect(getByRole('list', { name: 'Stages path' }).textContent).toContain('Echo, A');
    expect(getByRole('list', { name: 'Monitor parallel path' }).textContent).toContain('Echo, B');
  });

  test('a direct path has a textual equivalent and no inactive buttons', () => {
    const { getByRole, queryByRole } = render(RoutingDiagram, {
      paths: [{ ...path, nodes: [] }],
      emptyText: 'Through',
    });
    expect([...getByRole('list').children].map((item) => item.textContent)).toEqual([
      'Input',
      'Through',
      'Output',
    ]);
    expect(queryByRole('button')).toBeNull();
  });
});
