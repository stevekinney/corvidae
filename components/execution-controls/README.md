# @lostgradient/execution-controls

Browser-only Svelte controls for model connections, Workers and usage. They load nothing, store nothing and hold no credential.

## Install

```sh
npm install @lostgradient/execution-controls @lostgradient/cinder @lostgradient/model-connections svelte
```

Cinder, model-connections and Svelte are peer dependencies. Load Cinder's base stylesheet once, with `import '@lostgradient/cinder/styles'`; each control brings its own.

A project that type-checks with `skipLibCheck: false` needs `esnext.disposable` in `compilerOptions.lib`, because Cinder's Shiki dependency declares `Symbol.dispose`.

## Model connections

The picker presents each provider account, its status, the actions the host permits, and the models a person can choose. The host maps its own data to `ModelConnectionPresentation` and owns `selected`.

```svelte
<ModelConnectionPicker
  label="Model connections"
  {connections}
  {selected}
  onSelect={(selection) => (selected = selection)}
  onAction={(connectionId, actionId) => host.run(connectionId, actionId)}
/>
```

Leave out `onSelect` for a read-only view, and `onAction` to draw no actions. A selected model the catalog no longer lists stays visible and unavailable; the picker never chooses another.

## Workers

`@lostgradient/execution-controls/workers` presents Workers: name, status and whether new work may go there, where work runs, last seen, capabilities, and the actions the host permits. Every row shows the Worker's identifier beside its name and carries it in the accessible names, because two names can look the same however they are compared. The list performs nothing. The host maps its own records to `WorkerPresentation`, owns `selectedWorkerId` and confirms each action.

```svelte
<WorkerList
  label="Workers"
  {workers}
  selectedWorkerId={chosen}
  onSelect={(workerId) => host.choose(workerId)}
  onAction={(workerId, actionId) => host.confirm(workerId, actionId)}
/>
```

Only a connected Worker with `eligibility: { kind: 'eligible' }` can be chosen. A read-only or revoked Worker draws no control. A status the list does not recognize is treated as `unknown`. An action with a blank label is not drawn.

Mark an action that removes or destroys something `destructive`, and give it an `icon`, a snippet drawn before its label and hidden from assistive technology. A destructive action draws as ghost-danger, red words with no fill at rest, even when it is also `primary`.

`standing` puts the host's own words and dot tone where the status's would be, for what a connection state cannot say, such as a Worker that is paired and has never connected. It changes only what is read: `status` still decides whether the Worker can be chosen, its actions and its other text. A blank label or a tone `StatusDot` does not know says the status instead. For the pairing states use `success` when paired, `pending` while setup is finishing and `danger` when setup did not finish. A revoked Worker is red by default; when its removal is finished and asks nothing more of anyone, give it `standing: { label: 'Access removed', tone: 'neutral' }`. The words must make sense without the color, because forced colors draws the dots alike.

```svelte
<script lang="ts">
  import { WorkerList, type WorkerPresentation } from '@lostgradient/execution-controls/workers';
  import UserMinus from '@lucide/svelte/icons/user-minus';

  const workers: readonly WorkerPresentation[] = [
    {
      id: 'wrk-7f3a',
      name: 'Studio desktop',
      status: 'offline',
      standing: { label: 'Finishing setup', tone: 'pending' },
      location: { kind: 'own-server' },
      actions: [{ id: 'remove', label: 'Remove access', destructive: true, icon: removeIcon }],
    },
  ];
</script>

{#snippet removeIcon()}<UserMinus />{/snippet}

<WorkerList
  label="Workers"
  {workers}
  onAction={(workerId, actionId) => host.confirm(workerId, actionId)}
/>
```

A row says so when its Worker is given without a location, a last-seen time or an `eligibility`, and when a connected one is given without `capabilities`. Set `unreportedVisible={false}` when the host never records them, so that every row doesn't repeat what isn't known. A value that is given is still shown, even when it can't be read as a time.

```svelte
<WorkerList
  label="Paired Workers"
  workers={[
    {
      id: 'wrk-7f3a',
      name: 'Studio desktop',
      status: 'offline',
      standing: { label: 'Paired', tone: 'neutral' },
    },
  ]}
  unreportedVisible={false}
/>
```

Worker identifiers must be unique in the list: rendering throws when two share one. Action identifiers must be unique within their Worker, or a focused button cannot be held to its action.

## Pending actions

The list does not announce that an action is under way. The host says so, with `disabledReason` on the action and its own live region:

```svelte
<script lang="ts">
  import { WorkerList, type WorkerPresentation } from '@lostgradient/execution-controls/workers';

  let { workers }: { workers: readonly WorkerPresentation[] } = $props();
  let pending = $state<string>();
  const shown = $derived(
    workers.map((worker) =>
      worker.id !== pending
        ? worker
        : {
            ...worker,
            actions: worker.actions?.map((action) => ({ ...action, disabledReason: 'Draining' })),
          },
    ),
  );
</script>

<p role="status">{pending === undefined ? '' : `Draining ${pending}`}</p>
<WorkerList label="Workers" workers={shown} onAction={(workerId) => (pending = workerId)} />
```

## Usage

`@lostgradient/execution-controls/usage` presents one model call's or one period's usage: the billing source, where the sender says it ran, token counts, what was charged, the provider's quota and a budget. It fetches nothing, converts no event and works out no price or total. The host maps its own records to `UsageRecord`.

```svelte
<UsageBreakdown
  label="Reply usage"
  usage={{
    billing: 'plan',
    runtime: 'local',
    tokens: {
      input: { quality: 'provider-reported', value: '18250' },
      output: { quality: 'unknown' },
    },
    charge: { kind: 'covered-by-plan' },
  }}
/>
```

The words follow the revision 2 semantic event: a value is `provider-reported`, `estimated` or `unknown`, and `runtime` is `local`, `hosted`, `customer-managed` or `unknown`. A reported value stands alone, with one note above the figures when any is reported; an estimate is marked. Other names differ from the event on purpose (`quality`, `value`, `input`, epoch milliseconds): these are display props, and the host’s adapter converts. A charge is never an estimate, and a price worked out from a list is a `modeledRetailValues` entry. `billing: 'none'` takes no charge and only `billing: 'plan'` can be `covered-by-plan`.

Counts are whole decimal strings or `bigint`, and amounts are decimal strings with a three-letter currency; none passes through `Number`, and stated decimal places are kept. A value that is not canonical, such as a sign, an exponent, a leading zero or more than 100 digits before or after the point, reads as unknown.

A bar is drawn only for a stated share, or when what was used or what remains has the same unit and currency as a limit above zero and no stated figure disagrees; where one of two disagreeing figures is an estimate, the reported one draws it. "Limit reached" is said when nothing remains in the limit’s own unit, or when what was used meets the limit and nothing says some remains, and never beside a bar that shows otherwise.

`status` is `loading` or `empty`, which take no figures, or `delayed` or `failed`, which may keep the figures the host still has. With no status and no figures, nothing was recorded. Above kept figures the default words say they are from earlier. Times are in the viewer's zone, and UTC until the page is mounted; pass `timeZone` to fix one. A replaced value is not announced; the host owns any live region.
