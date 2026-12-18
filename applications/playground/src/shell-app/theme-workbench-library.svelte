<script lang="ts">
  /*
   * The theme menu: its trigger names the open theme, and the menu holds everything done to a
   * whole theme. It lists the themes saved in this browser (choosing one opens it), then New,
   * Rename and Duplicate (UX audit C7: New theme and Duplicate share one dialog that names the
   * theme and says what it starts from: Cinder's default, a copy of this theme, or a starting
   * look; the list of themes shows even when there is one), then the two whole-theme resets (one color mode, or every change; both
   * can be undone), then Trash and Move to Trash. Rename keeps its dialog open with the error on
   * the field when the name is taken; Move to Trash names the theme; Trash restores a theme or
   * deletes it permanently behind a confirmation that names what is lost.
   */
  import { Button, ConfirmDialog, Dropdown, Input, Modal, RadioGroup } from '@lostgradient/cinder';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { trashedThemes } from './theme-library.ts';
  import { STARTING_LOOKS, startingLookById, startingLookState } from './theme-starting-looks.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { controller: ThemeBuilderController; workbench: ThemeWorkbenchState };
  let { controller, workbench }: Props = $props();

  type NameDialog = { mode: 'create' | 'rename'; id: string | null } | null;
  let nameDialog = $state<NameDialog>(null);
  let nameText = $state('');
  let nameError = $state<string | undefined>(undefined);
  /** What a new theme starts from: Cinder's default, a copy of the open theme, or a look id. */
  let start = $state('default');
  let deleting = $state<string | null>(null);
  let trashOpen = $state(false);
  let permanent = $state<string | null>(null);
  /** The whole-theme reset waiting for its confirmation: one color mode, or every change. */
  let resetting = $state<
    { kind: 'theme' } | { kind: 'color-mode'; colorMode: 'light' | 'dark' } | null
  >(null);
  let notice = $state('');

  const activeId = $derived(controller.library.activeId);
  const name = $derived(controller.draft?.envelope.name ?? workbench.themeName);
  const themes = $derived(
    controller.activeThemes.map((entry) => ({
      id: entry.draft.envelope.id,
      name: entry.draft.envelope.name,
    })),
  );
  const trash = $derived(trashedThemes(controller.library));
  const mode = $derived(workbench.context.colorMode);
  const nameOf = (id: string | null): string =>
    id === null ? '' : (controller.library.entries[id]?.draft.envelope.name ?? '');

  function openName(next: 'create' | 'rename', from = 'default'): void {
    nameDialog = { mode: next, id: activeId };
    nameText = next === 'rename' ? name : from === 'copy' ? `${name} copy` : '';
    nameError = undefined;
    start = from;
  }

  /** Commit a starting look as the new theme's first edit; a problem comes back as text. */
  async function applyLook(lookId: string): Promise<string | null> {
    const look = startingLookById(lookId);
    const draft = controller.draft;
    if (look === undefined || draft === null) return null;
    const { id } = draft.envelope;
    const { revision } = draft;
    const isCurrent = (): boolean =>
      controller.draft?.envelope.id === id && controller.draft.revision === revision;
    const result = await startingLookState({
      look,
      envelope: draft.envelope,
      evaluator: controller.themeEvaluator,
      revision,
      isCurrent,
    }).catch((thrown: unknown) => ({
      ok: false as const,
      message: thrown instanceof Error ? thrown.message : String(thrown),
    }));
    // Another edit or theme switch while the colors were fitted wins; the look is dropped.
    if (!isCurrent()) return null;
    if (!result.ok) return result.message;
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Start from ${look.name}`,
      edit: { kind: 'replace', state: result.state },
    });
    if (!outcome.ok) return outcome.message;
    controller.noteAction(`Started from ${look.name}. Undo brings back Cinder’s default.`);
    return null;
  }

  async function createFrom(): Promise<void> {
    if (start === 'copy') {
      if (activeId === null) return;
      const copied = await controller.duplicateTheme(activeId);
      if (!copied.ok) {
        nameError = copied.message;
        return;
      }
      const renamed = controller.renameTheme(copied.id, nameText);
      // The copy exists; a name problem is fixed by renaming it, never by copying again.
      if (renamed.ok) nameDialog = null;
      else {
        nameDialog = { mode: 'rename', id: copied.id };
        nameError = renamed.message;
      }
      return;
    }
    const created = await controller.createTheme(nameText);
    if (!created.ok) {
      nameError = created.message;
      return;
    }
    nameDialog = null;
    if (start !== 'default') notice = (await applyLook(start)) ?? '';
  }

  async function submitName(): Promise<void> {
    if (nameDialog === null) return;
    if (nameDialog.mode === 'create') {
      await createFrom();
      return;
    }
    const result =
      nameDialog.id === null
        ? { ok: false as const, message: 'That theme no longer exists.' }
        : controller.renameTheme(nameDialog.id, nameText);
    if (result.ok) nameDialog = null;
    else nameError = result.message;
  }

  async function confirmDelete(): Promise<void> {
    const id = deleting;
    deleting = null;
    if (id !== null) await controller.deleteTheme(id);
  }

  async function confirmPermanent(): Promise<void> {
    const id = permanent;
    permanent = null;
    if (id !== null) {
      const result = await controller.permanentlyDeleteTheme(id);
      notice = result.ok ? '' : result.message;
    }
  }
</script>

<div class="library" data-testid="theme-library">
  <Dropdown id="theme-builder-theme-menu">
    <Dropdown.Trigger variant="secondary" size="sm" aria-label={`Theme: ${name}`}>
      <span class="library__name" data-testid="theme-name">{name}</span>
    </Dropdown.Trigger>
    <Dropdown.Menu>
      {#if themes.length > 0}
        <Dropdown.Label>Your themes</Dropdown.Label>
        {#each themes as theme (theme.id)}
          <Dropdown.Item
            itemRole="menuitemradio"
            checked={theme.id === activeId}
            onclick={() => void controller.switchTheme(theme.id)}
          >
            {theme.name}
          </Dropdown.Item>
        {/each}
        <Dropdown.Separator />
      {/if}
      <Dropdown.Item onclick={() => openName('create')}>New theme…</Dropdown.Item>
      <Dropdown.Item onclick={() => openName('rename')}>Rename…</Dropdown.Item>
      <Dropdown.Item onclick={() => openName('create', 'copy')}>Duplicate…</Dropdown.Item>
      <Dropdown.Separator />
      <Dropdown.Item onclick={() => (resetting = { kind: 'color-mode', colorMode: mode })}>
        Reset {mode} mode…
      </Dropdown.Item>
      <Dropdown.Item onclick={() => (resetting = { kind: 'theme' })}>Reset theme…</Dropdown.Item>
      <Dropdown.Separator />
      <Dropdown.Item onclick={() => (trashOpen = true)}>Trash ({trash.length})</Dropdown.Item>
      <Dropdown.Item variant="danger" onclick={() => (deleting = activeId)}>
        Move to Trash
      </Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
  {#if notice !== ''}
    <p class="library__error" role="alert">{notice}</p>
  {/if}
</div>

<Modal
  open={nameDialog !== null}
  title={nameDialog?.mode === 'rename' ? 'Rename theme' : 'New theme'}
  onDismiss={() => (nameDialog = null)}
>
  <form
    id="theme-name-form"
    class="name-form"
    onsubmit={(event) => {
      event.preventDefault();
      void submitName();
    }}
  >
    <Input
      id="theme-name-input"
      label="Theme name"
      description="Up to 80 characters, and different from your other themes."
      autofocus
      value={nameText}
      {...nameError === undefined ? {} : { error: nameError }}
      onValueChange={(next) => {
        nameText = next;
        nameError = undefined;
      }}
    />
    {#if nameDialog?.mode === 'create'}
      <RadioGroup name="theme-start" label="Start from" bind:value={start}>
        <RadioGroup.Option
          id="theme-start-default"
          value="default"
          label="Cinder’s default"
          description="Every value as Cinder ships it."
        />
        {#if activeId !== null}
          <RadioGroup.Option
            id="theme-start-copy"
            value="copy"
            label={`A copy of “${name}”`}
            description="Every change you made, in a theme of its own."
          />
        {/if}
        {#each STARTING_LOOKS as look (look.id)}
          <RadioGroup.Option
            id={`theme-start-${look.id}`}
            value={look.id}
            label={look.name}
            description={look.description}
          />
        {/each}
      </RadioGroup>
    {/if}
  </form>
  {#snippet footer()}
    <Button label="Cancel" variant="secondary" onclick={() => (nameDialog = null)} />
    <Button
      label={nameDialog?.mode === 'rename' ? 'Rename' : 'Create'}
      variant="primary"
      type="submit"
      form="theme-name-form"
    />
  {/snippet}
</Modal>

<ConfirmDialog
  open={deleting !== null}
  title={`Move “${nameOf(deleting)}” to Trash?`}
  description={`“${nameOf(deleting)}” moves to Trash. You can restore it from Trash until you delete it permanently.`}
  confirmLabel="Move to Trash"
  destructive
  onConfirm={() => void confirmDelete()}
  onCancel={() => (deleting = null)}
/>

<Modal open={trashOpen} title="Trash" onDismiss={() => (trashOpen = false)}>
  {#if trash.length === 0}
    <p>Trash is empty.</p>
  {:else}
    <ul class="trash" aria-label="Themes in Trash">
      {#each trash as entry (entry.draft.envelope.id)}
        <li>
          <span>{entry.draft.envelope.name}</span>
          <Button
            label="Restore"
            variant="secondary"
            size="sm"
            aria-label={`Restore ${entry.draft.envelope.name}`}
            onclick={async () => {
              await controller.restoreTheme(entry.draft.envelope.id);
              trashOpen = false;
            }}
          />
          <Button
            label="Delete permanently"
            variant="danger"
            size="sm"
            aria-label={`Delete ${entry.draft.envelope.name} permanently`}
            onclick={() => (permanent = entry.draft.envelope.id)}
          />
        </li>
      {/each}
    </ul>
  {/if}
</Modal>

<!-- A whole-theme reset undoes many edits at once from one menu item, beside items that change
     nothing, so it asks first. Undo still brings the values back, and the dialog says so. -->
<ConfirmDialog
  open={resetting !== null}
  title={resetting?.kind === 'color-mode'
    ? `Reset ${resetting.colorMode} mode?`
    : `Reset “${name}”?`}
  description={resetting?.kind === 'color-mode'
    ? `Every value you set for ${resetting.colorMode} mode goes back to Cinder’s. Values shared by both modes stay. Undo brings them back.`
    : `Every value you changed, in light and dark mode, goes back to Cinder’s. Undo brings them back.`}
  confirmLabel={resetting?.kind === 'color-mode'
    ? `Reset ${resetting.colorMode} mode`
    : 'Reset theme'}
  destructive
  onConfirm={() => {
    const scope = resetting;
    resetting = null;
    if (scope !== null)
      void controller.reset(
        scope,
        scope.kind === 'color-mode' ? `Reset ${scope.colorMode} mode` : 'Reset theme',
      );
  }}
  onCancel={() => (resetting = null)}
/>

<ConfirmDialog
  open={permanent !== null}
  title={`Permanently delete “${nameOf(permanent)}”?`}
  description={permanent === null ? '' : controller.permanentDeleteCopy(permanent)}
  confirmLabel="Delete permanently"
  destructive
  onConfirm={() => void confirmPermanent()}
  onCancel={() => (permanent = null)}
/>

<style>
  .library {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  /* The button's tight line box is shorter than the letters at large text sizes; the padding
     gives them room inside the clip, and the margin keeps the button's height. */
  /*
   * A long theme name wraps inside the menu button rather than hiding its end behind an
   * ellipsis: the name is how a reader tells themes apart. It breaks between words, and inside
   * a word only when that word is too long for a line of its own.
   */
  .library__name {
    display: inline-block;
    min-width: 0;
    max-width: 16rem;
    white-space: normal;
    overflow-wrap: break-word;
    text-align: start;
    line-height: 1.25;
    margin-block: -0.125em;
    vertical-align: bottom;
  }
  .name-form {
    display: grid;
    gap: 16px;
  }
  .library__error {
    margin: 0;
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
    font-size: var(--cinder-text-sm);
  }
  .trash {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .trash li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .trash span {
    flex: 1 1 8rem;
    overflow-wrap: anywhere;
  }
</style>
