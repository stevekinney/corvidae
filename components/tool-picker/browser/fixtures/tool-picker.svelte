<script lang="ts">
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import {
    default as ToolPicker,
    type ToolPickerGroup,
    type ToolPickerItem,
  } from '@lostgradient/tool-picker/components/tool-picker/index.ts';

  // The picker opens already, so the capture shows the dialog the component draws.
  let open = $state(true);
  let selected = $state<string[]>(['lookup-order', 'issue-refund', 'triage-refunds']);

  const groups: ToolPickerGroup[] = [
    { name: 'Built in' },
    { name: 'GitHub' },
    { name: 'Skills', note: 'they follow the tools they use' },
  ];

  const items: ToolPickerItem[] = [
    {
      value: 'discover-agents',
      label: 'Discover agents',
      code: 'bureau:discover-agents',
      description: 'Finds other agents by name or description',
      group: 'Built in',
      meta: 'Reads',
      detail: 'Never (default)',
    },
    {
      value: 'workflows-create',
      label: 'Create workflow',
      code: 'workflows-create',
      description: 'Drafts a workflow from a description',
      group: 'Built in',
      meta: 'Changes things',
      detail: 'On changes (default)',
    },
    {
      value: 'lookup-order',
      label: 'Lookup order',
      code: 'lookup-order',
      description: 'Looks an order up by its ID',
      group: 'Built in',
      meta: 'Reads',
      detail: 'Never (default)',
    },
    {
      value: 'issue-refund',
      label: 'Issue refund',
      code: 'issue-refund',
      description: 'Refunds an order to the original card',
      group: 'Built in',
      meta: 'Dangerous',
      detail: 'Always (default)',
    },
    {
      value: 'triage-refunds',
      label: 'Triage refunds',
      code: 'triage-refunds',
      description: 'Decides whether a refund request is allowed',
      group: 'Built in',
      meta: 'Changes things',
      detail: 'On changes (default)',
    },
    {
      value: 'list-issues',
      label: 'List issues',
      code: 'list_issues',
      description: 'Lists issues in a GitHub repository',
      group: 'GitHub',
      meta: 'Reads',
      detail: 'Never (default)',
    },
    {
      value: 'delete-branch',
      label: 'Delete branch',
      code: 'delete_branch',
      description: 'Deletes a branch from a GitHub repository',
      group: 'GitHub',
      meta: 'Dangerous',
      detail: 'Always (default)',
    },
    {
      value: 'release-notes',
      label: 'Release notes',
      code: 'release-notes',
      suffix: 'Skill',
      description: 'Drafts release notes from merged pull requests',
      group: 'Skills',
      detail: 'Follows its tools',
      selectable: false,
    },
  ];
</script>

<Button variant="secondary" onclick={() => (open = true)}>Add tools and skills</Button>

<ToolPicker bind:open bind:selected {items} {groups} />
