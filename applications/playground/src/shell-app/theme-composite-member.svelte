<script lang="ts">
  /*
   * One member of a composite (COR-488). The field it renders is the one the foundation and
   * color editors already use for that kind of value: the numeric field for dimensions,
   * durations and numbers, the font stack, the cubic-bezier field, and the color field with its
   * picker. A member that is a reference shows the reference and keeps it; it becomes a literal
   * only through that member's own "Unlink" button.
   */
  import { Button, Checkbox } from '@lostgradient/cinder';

  import { unlinkIcon } from './theme-action-icons.svelte';
  import type { CatalogueRow } from './theme-builder-catalogue.ts';
  import ThemeColorField from './theme-color-field.svelte';
  import type { Member, MemberSpec } from './theme-composite-values.ts';
  import ThemeFoundationBezierField from './theme-foundation-bezier-field.svelte';
  import ThemeFoundationFontStack from './theme-foundation-font-stack.svelte';
  import ThemeFoundationScalarField from './theme-foundation-scalar-field.svelte';
  import type { FieldErrors, FoundationFields } from './theme-foundation-values.ts';

  type Props = {
    spec: MemberSpec;
    member: Member;
    /** The error key of this member, for example `layers.1.blur`. */
    at: string;
    errors: FieldErrors;
    idBase: string;
    /** The layer, or the token, this member belongs to. */
    subject: string;
    disabled: boolean;
    onchange: (next: Member) => void;
    onreplace: () => void;
    onenter: () => void;
  };
  let { spec, member, at, errors, idBase, subject, disabled, onchange, onreplace, onenter }: Props =
    $props();

  // The numeric field reads only the usage limit and kind of a row; a member supplies both.
  const shim = $derived({ type: spec.kind, profile: spec.profile } as unknown as CatalogueRow);
  // A field sits inside its layer's labelled group, so it names only its own part.
  const label = (part: string): string =>
    part === 'value' || part === 'weight' ? spec.label : `${spec.label} ${part}`;
  const problem = (key: string = at): FieldErrors => {
    const message = errors[key];
    return message === undefined ? {} : { amount: message, x1: message, families: message };
  };
  const bezierPoints = $derived(
    member.kind === 'bezier' && member.fields.kind === 'cubicBezier'
      ? member.fields.points.map(Number)
      : null,
  );

  const scalar = (next: FoundationFields): void => onchange({ kind: 'scalar', fields: next });
  const noGesture = { begin: () => undefined, end: () => undefined };
</script>

<div class="member" data-member={spec.key}>
  {#if member.kind === 'ref'}
    <p class="member__reference">
      <span class="member__name">{spec.label}</span>
      is linked to
      <code>{typeof member.value === 'string' ? member.value : JSON.stringify(member.value)}</code>
    </p>
    <Button
      label="Unlink"
      leadingIcon={unlinkIcon}
      aria-label={`Unlink ${subject} ${spec.label}`}
      variant="secondary"
      size="sm"
      {disabled}
      onclick={onreplace}
    />
  {:else if member.kind === 'opaque'}
    <p class="member__reference">
      <span class="member__name">{spec.label}</span>
      is preserved as written; this editor does not read its shape:
      <code>{JSON.stringify(member.value)}</code>
    </p>
  {:else if member.kind === 'scalar' && (member.fields.kind === 'dimension' || member.fields.kind === 'duration' || member.fields.kind === 'number' || member.fields.kind === 'fontWeight')}
    <ThemeFoundationScalarField
      row={shim}
      fields={member.fields}
      errors={problem()}
      {idBase}
      {label}
      hinted={false}
      {disabled}
      onchange={scalar}
      onslide={(amount) => scalar({ ...member.fields, amount } as FoundationFields)}
      ongesture={noGesture}
      {onenter}
    />
  {:else if member.kind === 'family' && member.fields.kind === 'fontFamily'}
    <ThemeFoundationFontStack
      fields={member.fields}
      errors={errors[at] === undefined ? {} : { families: errors[at] }}
      {idBase}
      label={() => spec.label}
      {disabled}
      onchange={(next) => onchange({ kind: 'family', fields: next })}
      {onenter}
    />
  {:else if member.kind === 'bezier' && member.fields.kind === 'cubicBezier'}
    <ThemeFoundationBezierField
      fields={member.fields}
      errors={errors[at] === undefined ? {} : { x1: errors[at] }}
      {idBase}
      {label}
      {disabled}
      committed={bezierPoints}
      onchange={(next) => onchange({ kind: 'bezier', fields: next })}
      {onenter}
    />
  {:else if member.kind === 'color'}
    <ThemeColorField
      id={`${idBase}-text`}
      label={spec.label}
      {subject}
      text={member.text}
      error={errors[at]}
      {disabled}
      onchange={(text) => onchange({ ...member, text })}
      {onenter}
    />
  {:else if member.kind === 'boolean' || member.kind === 'absent'}
    <Checkbox
      id={`${idBase}-flag`}
      label={spec.label}
      checked={member.kind === 'boolean' && member.value}
      {disabled}
      onCheckedChange={(checked) =>
        onchange(checked ? { kind: 'boolean', value: true } : { kind: 'absent' })}
    />
  {/if}
</div>

<style>
  .member {
    display: grid;
    gap: 8px;
    justify-items: stretch;
    min-width: 0;
  }
  .member__reference {
    margin: 0;
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .member__name {
    font-weight: var(--cinder-font-semibold);
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
  }
</style>
