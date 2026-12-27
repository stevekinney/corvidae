/**
 * Machine-readable component API contract.
 *
 * This module is the source of truth for each component's public props and snippets.
 * `src/api-contract.test.ts` checks every component's exported Props type against it,
 * and fails with a named error when:
 *   - a listed prop is missing from Props, or its optionality or `type_kind` differs;
 *   - a listed required snippet is missing from Props;
 *   - an inline Props member is in neither `props` nor `snippets`;
 *   - a declared generic or its constraint is missing from `<script generics>`.
 * The test does not compare `default`, snippet `kind` or `tupleArity`, or snippet
 * optionality: those fields document the component and are not enforced.
 *
 * Shape definitions mirror §Canonical Props shape in the plan:
 *   'literal'      — TSTypeLiteral (Shape A, no ...rest)
 *   'intersection' — TSIntersectionType (Shape B, has ...rest: SomeHTMLAttributes)
 *   'union'        — TSUnionType (Shape C, discriminated arms)
 *
 * Default definitions:
 *   { kind: 'literal',       value: <V> }      — plain default
 *   { kind: 'bindable',      value: <V> }      — $bindable(<V>) with a value
 *   { kind: 'bindable-empty' }                 — $bindable() with no argument
 *   undefined                                  — required, no default
 */

export type DefaultSpec =
  | { kind: 'literal'; value: unknown }
  | { kind: 'bindable'; value: unknown }
  | { kind: 'bindable-empty' }
  | undefined;

export type SnippetSpec =
  | { kind: 'zero-arg'; optional: boolean }
  | { kind: 'parameterized'; tupleArity: number; optional: boolean };

export type PropSpec = {
  optional: boolean;
  type_kind:
    | 'TSStringKeyword'
    | 'TSBooleanKeyword'
    | 'TSNumberKeyword'
    | 'TSLiteralType'
    | 'TSUnionType'
    | 'TSTypeReference'
    | 'TSArrayType'
    | 'TSFunctionType'
    | 'TSTypeOperator'
    | 'TSTypeLiteral'
    | 'TSIndexedAccessType'
    | 'TSUndefinedKeyword';
  default?: DefaultSpec;
};

export type ContractArm = {
  kind: 'literal' | 'intersection';
  html_attrs?: string;
  props: Record<string, PropSpec>;
  snippets: Record<string, SnippetSpec>;
};

export type ComponentContract = {
  kind: 'literal' | 'intersection' | 'union';
  html_attrs?: string;
  props?: Record<string, PropSpec>;
  snippets?: Record<string, SnippetSpec>;
  arms?: ContractArm[];
  generics?: Array<{ name: string; constraint?: string }>;
};

const L = (value: unknown): DefaultSpec => ({ kind: 'literal', value });
const B = (value: unknown): DefaultSpec => ({ kind: 'bindable', value });
const BE: DefaultSpec = { kind: 'bindable-empty' };
const REQUIRED: DefaultSpec = undefined; // required prop — caller must supply, no default in $props()
const NO_DEFAULT: DefaultSpec = undefined; // optional prop — present in $props() destructuring but no default expression

const s0 = (optional: boolean): SnippetSpec => ({ kind: 'zero-arg', optional });
const sp = (tupleArity: number, optional: boolean): SnippetSpec => ({
  kind: 'parameterized',
  tupleArity,
  optional,
});

export const CONTRACT: Record<string, ComponentContract> = {
  accordion: {
    kind: 'literal',
    props: {
      multiple: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      headingLevel: { optional: true, type_kind: 'TSTypeReference', default: L(3) },
      expandedIds: { optional: false, type_kind: 'TSArrayType', default: B([]) },
      onExpandedIdsChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(false),
    },
  },

  'accordion-item': {
    kind: 'literal',
    props: {
      id: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      title: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      headingLevel: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      lazy: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      style: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      meta: s0(true),
      children: s0(false),
    },
  },

  alert: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('info') },
      dismissible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      onDismiss: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
      heading: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {
      children: s0(false),
      icon: s0(true),
      actions: s0(true),
    },
  },

  badge: {
    kind: 'union',
    arms: [
      {
        kind: 'intersection',
        html_attrs: 'HTMLAttributes',
        props: {
          variant: { optional: true, type_kind: 'TSTypeReference', default: L('neutral') },
          appearance: { optional: true, type_kind: 'TSUnionType', default: L('soft') },
          size: { optional: true, type_kind: 'TSTypeReference', default: L('md') },
          monospace: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
          truncate: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
          severity: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
          class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
          subscriptionState: { optional: false, type_kind: 'TSTypeReference', default: REQUIRED },
        },
        snippets: {
          children: s0(true),
        },
      },
      {
        kind: 'intersection',
        html_attrs: 'HTMLAttributes',
        props: {
          variant: { optional: true, type_kind: 'TSTypeReference', default: L('neutral') },
          appearance: { optional: true, type_kind: 'TSUnionType', default: L('soft') },
          size: { optional: true, type_kind: 'TSTypeReference', default: L('md') },
          monospace: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
          truncate: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
          severity: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
          class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
          subscriptionState: {
            optional: true,
            type_kind: 'TSUndefinedKeyword',
            default: NO_DEFAULT,
          },
        },
        snippets: {
          children: s0(false),
        },
      },
    ],
  },

  // COR-239: ButtonProps was `ButtonOnlyProps | LinkButtonProps` (each arm a TSTypeReference to
  // its own named alias), which the AST-only checker below already treated as `unresolvable` —
  // it validated arm *count* only, never these per-arm `props`. Restructuring ButtonProps to
  // `SharedHtmlAttributes & DataAttributes & PadUnion<ButtonDiscriminant> & { ...cinder props }`
  // (see button.types.ts) to avoid TS2590 makes it a genuine `TSIntersectionType`, so this
  // contract now checks real, previously-unchecked ground: the cinder-specific props inlined as
  // the intersection's trailing literal. The href/button discriminant itself (and icon-only
  // naming/visual constraints) is not checked here: this AST-only checker cannot assign object literals against the type.
  button: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('soft') },
      size: { optional: true, type_kind: 'TSTypeReference', default: L('md') },
      fullWidth: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      touchFace: { optional: true, type_kind: 'TSUnionType', default: L(false) },
      loading: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      loadingStatus: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      loadingWidth: { optional: true, type_kind: 'TSUnionType', default: L('hold') },
      mutating: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      quiet: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      flush: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      shortcut: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: { children: s0(true), leadingIcon: s0(true), trailingIcon: s0(true) },
  },

  // COR-239: CardProps was `CardPlain | CardWithHeader | CardWithTitle` (each arm a
  // TSTypeReference to its own named alias), which the AST-only checker below already treated
  // as `unresolvable` — it validated arm *count* only, never these per-arm `props`.
  // Restructuring CardProps to `SharedHtmlAttributes & DataAttributes & PadUnion<CardDiscriminant>
  // & { ...cinder props }` (see card.types.ts) to avoid TS2590 makes it a genuine
  // `TSIntersectionType`, so this contract now checks real, previously-unchecked ground: the
  // cinder-specific props inlined as the intersection's trailing literal. The header/title
  // exclusivity and div/anchor/button discriminant are not checked here: this AST-only checker
  // cannot assign object literals against the type.
  card: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('card') },
      edge: { optional: true, type_kind: 'TSTypeReference', default: L('border') },
      // COR-3620: a filled card with no line or shadow.
      edged: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      headerDivider: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      tone: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      suggestedLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Suggested') },
      bodyTone: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      footerTone: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      headerTone: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      edgeToEdgeOnMobile: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      padding: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      mediaPosition: { optional: true, type_kind: 'TSTypeReference', default: L('top') },
      mediaAspectRatio: { optional: true, type_kind: 'TSUnionType', default: L('16 / 9') },
    },
    // `children` is required in every real CardDiscriminant arm, but that discriminant lives
    // inside `PadUnion<...>`, not this flat literal, so the AST checker can't see it here —
    // marked optional so it isn't flagged as missing; the real requirement lives in the type.
    snippets: { children: s0(true), footer: s0(true), header: s0(true), media: s0(true) },
  },

  'data-list': {
    kind: 'literal',
    generics: [{ name: 'T' }],
    props: {
      items: { optional: false, type_kind: 'TSArrayType', default: REQUIRED },
      key: { optional: false, type_kind: 'TSFunctionType', default: REQUIRED },
      density: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      statusColumn: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      statusTrack: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      trailingTrack: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      trailingAlign: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      groupBy: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      insertionAnnouncement: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: sp(1, false),
      empty: s0(true),
    },
  },

  // COR-239: DropdownProps was `LegacyDropdownProps | CompoundDropdownProps` (each arm a
  // TSTypeReference to its own named alias), which the AST-only checker below already treated
  // as `unresolvable` — it validated arm *count* only, never these per-arm `props`.
  // Restructuring DropdownProps to `SharedHtmlAttributes & DataAttributes &
  // PadUnion<DropdownDiscriminant> & { class?: string }` (see dropdown.types.ts) to avoid TS2590
  // makes it a genuine `TSIntersectionType`, so this contract now checks the one prop that
  // survives as a flat literal member; `open`/`id`/`placement`/`trigger`/`children` all live
  // inside the discriminant now and are not checked here.
  dropdown: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
      sheetBelow: { optional: true, type_kind: 'TSUnionType', default: L('760px') },
    },
    snippets: {},
  },

  // The Copy icon by default, named by `label` and shown in a tooltip; `textVisible` (or `children`)
  // adds words after the icon. `iconOnly` was removed when the icon became the default face.
  'copy-button': {
    kind: 'intersection',
    html_attrs: 'HTMLButtonAttributes',
    props: {
      value: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      html: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      image: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      confirmDuration: { optional: true, type_kind: 'TSNumberKeyword', default: L(1500) },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      copiedLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      textVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      appearance: { optional: true, type_kind: 'TSUnionType', default: L('default') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      onError: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onCopiedChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
    },
    snippets: { children: s0(true), confirmation: s0(true) },
  },

  // A monospace value that breaks anywhere, with a CopyButton on its last line.
  'copyable-value': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      value: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      breakHints: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      copiedLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {},
  },

  // Markdown source rendered as formatted content, with a policy for images and links.
  markdown: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      content: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      markdownNode: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      images: { optional: true, type_kind: 'TSUnionType', default: L(true) },
      links: { optional: true, type_kind: 'TSUnionType', default: L(true) },
      math: { optional: true, type_kind: 'TSUnionType', default: L(false) },
    },
    snippets: {},
  },

  // A split button: inside a ButtonGroup the trigger draws as a Button and takes its variant and
  // size from the Button beside it, unless `variant` or `size` set them.
  'dropdown-trigger': {
    kind: 'intersection',
    html_attrs: 'HTMLButtonAttributes',
    props: {
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      caretVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      iconOnly: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      variant: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      size: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      mutating: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
    },
    snippets: { children: s0(true) },
  },

  // COR-2327: a disabled item says why on a second line under its label, and names it as its
  // description, in place of a `title` that touch never shows.
  'dropdown-item': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      itemRole: { optional: true, type_kind: 'TSTypeReference', default: L('menuitem') },
      checked: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      inset: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      closeOnSelect: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      disabled: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      disabledReason: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
    },
    snippets: { children: s0(true) },
  },

  'empty-state': {
    kind: 'literal',
    props: {
      title: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      headingLevel: { optional: true, type_kind: 'TSUnionType', default: L(3) },
      kind: { optional: true, type_kind: 'TSTypeReference', default: L('first-use') },
      placement: { optional: true, type_kind: 'TSUnionType', default: L('content') },
      onClearFilters: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      clearFiltersLabel: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('Clear filters'),
      },
      actions: { optional: true, type_kind: 'TSTypeOperator', default: L([]) },
      actionsLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      icon: s0(true),
      illustration: s0(true),
      action: s0(true),
      children: s0(true),
    },
  },

  'file-upload': {
    kind: 'intersection',
    html_attrs: 'HTMLInputAttributes',
    props: {
      id: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      accept: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      multiple: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      maxSize: { optional: true, type_kind: 'TSNumberKeyword', default: NO_DEFAULT },
      maxFiles: { optional: true, type_kind: 'TSNumberKeyword', default: NO_DEFAULT },
      foldersAllowed: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      name: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('dropzone') },
      summary: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      rejectionMessage: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      cancelLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Cancel upload') },
      title: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('Drop files here'),
      },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      draggingLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Drop to add') },
      browseLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Browse files') },
      borderBeamVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      files: { optional: true, type_kind: 'TSArrayType', default: NO_DEFAULT },
      onFilesAccepted: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onFilesWithPaths: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onFilesChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onReject: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onFileCancel: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onFileRetry: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
    },
    snippets: {
      idle: s0(true),
      dragActive: s0(true),
      fileList: sp(2, true),
    },
  },

  'description-list': {
    kind: 'intersection',
    html_attrs: 'HTMLDListElement',
    props: {
      items: { optional: false, type_kind: 'TSArrayType', default: REQUIRED },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      stack: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      sideBySide: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      density: { optional: true, type_kind: 'TSUnionType', default: L('comfortable') },
      framed: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      actions: sp(1, true),
    },
  },

  footer: {
    kind: 'intersection',
    html_attrs: 'HTMLElement',
    props: {
      brand: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      groups: { optional: true, type_kind: 'TSArrayType', default: L([]) },
      legalLinks: { optional: true, type_kind: 'TSArrayType', default: L([]) },
      copyright: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      label: { optional: true, type_kind: 'TSStringKeyword', default: L('Footer') },
      social: { optional: true, type_kind: 'TSArrayType', default: L([]) },
      layout: { optional: true, type_kind: 'TSTypeReference', default: L('columns') },
      divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      logo: s0(true),
      aside: s0(true),
    },
  },

  'grouped-list': {
    kind: 'intersection',
    html_attrs: 'HTMLUListElement',
    props: {
      header: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      footer: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      more: { optional: true, type_kind: 'TSTypeLiteral', default: NO_DEFAULT },
      divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      // COR-3589: the group with no line around it, tinted in light.
      edged: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      // COR-3628: the time column as wide as the list's widest window.
      timeColumn: { optional: true, type_kind: 'TSUnionType', default: L('fixed') },
      onItemAdd: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      method: { optional: true, type_kind: 'TSUnionType', default: L('post') },
      hiddenFields: { optional: true, type_kind: 'TSTypeReference', default: L({}) },
      addLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Add an item') },
      addPlaceholder: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      addSubmitLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Add') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(true),
    },
  },

  'grouped-list-item': {
    kind: 'intersection',
    html_attrs: 'HTMLLiAttributes',
    props: {
      leadingKind: { optional: true, type_kind: 'TSTypeReference', default: L('icon') },
      timeWindow: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      timeCaption: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      urgency: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      staleAge: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      staleLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      // Text actions (COR-2329): buttons at the end of the row, full width under it on a phone.
      actions: { optional: true, type_kind: 'TSArrayType', default: NO_DEFAULT },
      actionsTogether: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      chevron: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      // COR-2227: the clamps, the one row tooltip, the chevron's column, and a row that arrives.
      chevronColumn: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      titleLines: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      subtitleLines: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      tooltip: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      subtitleTooltip: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      arriving: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      selected: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      suggested: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      suggestedLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Suggested') },
      href: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      target: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      rel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      title: s0(false),
      subtitle: s0(true),
      leading: s0(true),
      lead: s0(true),
      photo: s0(true),
      trailing: s0(true),
      action: s0(true),
    },
  },

  // The card body is built in (the getCardLabel title, then cardMeta with cardTrailing at its
  // inline end) unless `card` replaces it.
  'kanban-board': {
    kind: 'literal',
    generics: [{ name: 'Card' }],
    props: {
      columns: { optional: false, type_kind: 'TSArrayType', default: REQUIRED },
      getCardKey: { optional: false, type_kind: 'TSFunctionType', default: REQUIRED },
      getCardLabel: { optional: false, type_kind: 'TSFunctionType', default: REQUIRED },
      onColumnsChange: { optional: false, type_kind: 'TSFunctionType', default: REQUIRED },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      collapsible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      reorderColumns: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {
      card: sp(2, true),
      cardMeta: sp(2, true),
      cardTrailing: sp(2, true),
      columnHeader: sp(2, true),
      columnActions: sp(2, true),
      emptyColumn: sp(1, true),
    },
  },

  // One line per row with an icon-only Remove; an empty last row adds a pair, described by addLabel.
  'key-value-editor': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      entries: { optional: true, type_kind: 'TSArrayType', default: B([]) },
      onEntriesChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      secret: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      addLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Add pair') },
      removeLabel: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      keyLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Key') },
      valueLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Value') },
      monospace: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {},
  },

  input: {
    kind: 'intersection',
    html_attrs: 'HTMLInputAttributes',
    props: {
      id: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      value: { optional: false, type_kind: 'TSStringKeyword', default: B('') },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      error: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      // `disabled` has no default in the destructure — it resolves through FormField
      // context (`field.disabled`), so the prop carries no literal default.
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      type: { optional: true, type_kind: 'TSTypeReference', default: L('text') },
      onValueChangeRequest: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onValueChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      labelVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      required: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      optional: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      appearance: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      quietBorder: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      inputAttachment: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      units: { optional: true, type_kind: 'TSTypeOperator', default: NO_DEFAULT },
      unit: { optional: true, type_kind: 'TSUnionType', default: B(undefined) },
      unitLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      onUnitChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      size: { optional: true, type_kind: 'TSUnionType', default: L('md') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      descriptionAction: s0(true),
    },
  },

  link: {
    kind: 'intersection',
    html_attrs: 'HTMLAnchorAttributes',
    props: {
      href: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      underline: { optional: true, type_kind: 'TSTypeReference', default: L('hover') },
      color: { optional: true, type_kind: 'TSTypeReference', default: L('primary') },
      // `more` (COR-2329): small regular text with a chevron, the way out of a section or empty row.
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('inline') },
      external: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      newTabLabel: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('(opens in a new tab)'),
      },
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      touchTarget: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      target: { optional: true, type_kind: 'TSIndexedAccessType', default: NO_DEFAULT },
      rel: { optional: true, type_kind: 'TSIndexedAccessType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(false),
    },
  },

  'list-detail': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    generics: [{ name: 'T' }],
    props: {
      items: { optional: false, type_kind: 'TSArrayType', default: REQUIRED },
      key: { optional: false, type_kind: 'TSFunctionType', default: REQUIRED },
      label: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      openFirst: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      reopenFirst: { optional: true, type_kind: 'TSBooleanKeyword', default: B(true) },
      notFoundTitle: { optional: true, type_kind: 'TSStringKeyword', default: L('Not found') },
      notFoundDescription: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('This item is not in the list. It may have been removed.'),
      },
      selectedKey: { optional: true, type_kind: 'TSUnionType', default: B(null) },
      onSelectedKeyChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      selectionParameter: { optional: true, type_kind: 'TSUnionType', default: L('selected') },
      selectionLocation: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      storageKey: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      storage: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      pushBelow: { optional: true, type_kind: 'TSNumberKeyword', default: L(600) },
      stackBelow: { optional: true, type_kind: 'TSNumberKeyword', default: L(0) },
      defaultListWidth: { optional: true, type_kind: 'TSNumberKeyword', default: L(280) },
      maximumListWidth: { optional: true, type_kind: 'TSNumberKeyword', default: L(560) },
      flushDetail: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      flushList: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      squareFrame: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      listCollapsible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      listCollapsed: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      collapseListLabel: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('Hide list'),
      },
      expandListLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Show list') },
      groupBy: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      loading: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      // COR-2426: how many placeholder rows the list pane shows while `loading`.
      loadingRows: { optional: true, type_kind: 'TSNumberKeyword', default: L(5) },
      loadingLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Loading') },
      onLoadingCancel: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      backLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Back') },
      backVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: B(true) },
      compactActions: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      detailLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Details') },
      emptyTitle: { optional: true, type_kind: 'TSStringKeyword', default: L('Nothing selected') },
      emptyDescription: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('Choose an item from the list to see it here.'),
      },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      list: sp(2, true),
      listBody: sp(1, true),
      detail: sp(1, false),
      empty: s0(true),
      notFound: sp(1, true),
      listEmpty: s0(true),
      listFooter: s0(true),
      header: s0(true),
    },
  },

  modal: {
    kind: 'union',
    // ModalProps is a discriminated union of named aliases so TypeScript can require
    // describedById when role="alertdialog". The AST-only contract checker validates
    // union arity here; the component schema constraints cover the accessibility rule.
    arms: [
      {
        kind: 'literal',
        props: {
          open: { optional: false, type_kind: 'TSBooleanKeyword', default: B(false) },
          title: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
          dismissOnBackdropClick: {
            optional: true,
            type_kind: 'TSBooleanKeyword',
            default: L(true),
          },
          dismissOnEscape: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          closeButtonVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
          role: { optional: true, type_kind: 'TSLiteralType', default: L('dialog') },
          describedById: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
        },
        snippets: {
          children: s0(false),
          footer: s0(true),
        },
      },
      {
        kind: 'literal',
        props: {
          open: { optional: false, type_kind: 'TSBooleanKeyword', default: B(false) },
          title: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
          dismissOnBackdropClick: {
            optional: true,
            type_kind: 'TSBooleanKeyword',
            default: L(true),
          },
          dismissOnEscape: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          closeButtonVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
          class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
          role: { optional: false, type_kind: 'TSLiteralType', default: REQUIRED },
          describedById: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
        },
        snippets: {
          children: s0(false),
          footer: s0(true),
        },
      },
    ],
  },

  'menu-bar': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      id: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
      menus: { optional: false, type_kind: 'TSTypeOperator', default: REQUIRED },
      label: { optional: true, type_kind: 'TSStringKeyword', default: L('Application menu') },
      ariaLabelledby: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  navigation: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      placement: { optional: true, type_kind: 'TSTypeReference', default: L('top') },
      overflow: { optional: true, type_kind: 'TSUnionType', default: L('nowrap') },
      divided: { optional: true, type_kind: 'TSBooleanKeyword', default: B(true) },
      labelsVisible: { optional: true, type_kind: 'TSTypeReference', default: L('always') },
      menuTogglePlacement: {
        optional: true,
        type_kind: 'TSTypeReference',
        default: L('after-brand'),
      },
      mobileMenuOpen: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      onMobileMenuOpenChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      label: { optional: true, type_kind: 'TSStringKeyword', default: L('Main navigation') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      brand: s0(true),
      menuToggle: sp(1, true),
      items: sp(1, false),
      actions: s0(true),
    },
  },

  // COR-239: NavigationItemProps was `LinkArm | ButtonArm` (each arm a TSTypeReference to its
  // own named alias), which the AST-only checker below already treated as `unresolvable` — it
  // validated arm *count* only, never real props. Restructuring NavigationItemProps to
  // `NavigationItemSharedHtmlAttributes & DataAttributes & PadUnion<LinkExtra | ButtonExtra> &
  // { ...cinder props }` (see navigation-item.types.ts) to avoid TS2590 makes it a genuine
  // `TSIntersectionType`, so this contract now checks real, previously-unchecked ground: the
  // cinder-specific props inlined as the intersection's trailing literal. The href/button
  // discriminant itself is not checked here: this AST-only checker cannot assign object literals
  // against the type.
  'navigation-item': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      active: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      current: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      variant: { optional: true, type_kind: 'TSUnionType', default: L('horizontal') },
    },
    snippets: { children: s0(false), icon: s0(true) },
  },

  'page-header': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      title: { optional: false, type_kind: 'TSUnionType', default: REQUIRED },
      titleSoft: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      headingLevel: { optional: true, type_kind: 'TSTypeReference', default: L(1) },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      tone: { optional: true, type_kind: 'TSTypeReference', default: L('plain') },
      eyebrow: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      description: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      overflow: { optional: true, type_kind: 'TSArrayType', default: NO_DEFAULT },
      overflowLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('More actions') },
      collapsed: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      collapsedBar: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      createAction: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      inset: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      divider: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      error: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      statusPlacement: { optional: true, type_kind: 'TSTypeReference', default: L('below') },
      narrowActions: { optional: true, type_kind: 'TSTypeReference', default: L('own-row') },
      narrowTitle: { optional: true, type_kind: 'TSTypeReference', default: L('visible') },
      compactActions: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      titleText: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      // COR-2438: a title of one line, ending in an ellipsis, with an inline status that drops under
      // it when there is no room beside it (a chat's conversation pane).
      titleLines: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      // COR-2423: a short caption under the actions' row (`string | Snippet`, as `description`
      // is), and the id a button's `aria-describedby` names it by.
      actionsNote: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      actionsNoteId: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {
      breadcrumbs: s0(true),
      actions: s0(true),
      decisions: s0(true),
      facts: s0(true),
      media: s0(true),
      art: s0(true),
      focal: s0(true),
      status: s0(true),
    },
  },

  pagination: {
    // `totalPages`, `hasPreviousPage`, `hasNextPage`, `onCurrentPageChange`, `onPrevious`, `onNext` and the
    // link props differ by mode, so they live in the `PaginationMode` union, which the AST checker cannot see here.
    // `pagination.types.test.ts` checks which of them each mode accepts.
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      currentPage: { optional: true, type_kind: 'TSNumberKeyword', default: B(1) },
      totalCount: { optional: true, type_kind: 'TSNumberKeyword', default: NO_DEFAULT },
      countLabel: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  select: {
    kind: 'intersection',
    html_attrs: 'HTMLSelectAttributes',
    props: {
      id: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      // Generic over the option value type: `value?: NoInfer<T>` (TSTypeReference),
      // now optional (aligns with the `$bindable()` runtime — undefined is the
      // unselected sentinel); `options: readonly SelectOption<T>[]` (TSTypeOperator).
      value: { optional: true, type_kind: 'TSTypeReference', default: BE },
      options: { optional: false, type_kind: 'TSTypeOperator', default: REQUIRED },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      // `disabled` has no default in the destructure — it resolves through FormField
      // context (`field.disabled`), so the prop carries no literal default.
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      labelVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      error: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      required: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      size: { optional: true, type_kind: 'TSUnionType', default: L('md') },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      width: { optional: true, type_kind: 'TSTypeReference', default: L('fill') },
      appearance: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      quietBorder: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      tone: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      presentation: { optional: true, type_kind: 'TSTypeReference', default: L('native') },
      placeholder: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      valuePrefix: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      groups: { optional: true, type_kind: 'TSTypeOperator', default: NO_DEFAULT },
      readonly: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      mutating: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // A loading select is disabled, with a spinner, until its options arrive.
      loading: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      onValueChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onValueChangeRequest: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      sheetBelow: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: { footer: s0(true), leading: sp(1, true) },
  },

  skeleton: {
    kind: 'literal',
    props: {
      width: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      height: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      radius: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
      lines: { optional: true, type_kind: 'TSNumberKeyword', default: L(1) },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('row') },
      rows: { optional: true, type_kind: 'TSNumberKeyword', default: L(3) },
      columns: { optional: true, type_kind: 'TSArrayType', default: L([]) },
      selectable: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-2329: a button block at the end of each `grouped` row.
      action: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-2227: a `grouped` row's icon block and its trailing bar.
      leading: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-3637: what that block stands for, as GroupedListItem's `leadingKind`.
      leadingKind: { optional: true, type_kind: 'TSUnionType', default: L('icon') },
      trailing: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-3557: a `grouped` surface with no line between its rows.
      divided: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      // COR-3613: a `grouped` surface with no edge, as GroupedList's.
      edged: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      // COR-3558: a `grouped` row drawn as a time-led GroupedListItem.
      timed: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-3628: the placeholder's time column, as GroupedList's.
      timeColumn: { optional: true, type_kind: 'TSUnionType', default: L('fixed') },
      chevronColumn: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      dayBand: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      // COR-2423: the day band's own words, its label and an optional muted detail
      // (`string | undefined`), drawn as text in place of the bar.
      dayBandLabel: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      dayBandDetail: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      statusColumn: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      framed: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      detailLine: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      delay: { optional: true, type_kind: 'TSNumberKeyword', default: L(0) },
      stillLoadingAfter: { optional: true, type_kind: 'TSNumberKeyword', default: NO_DEFAULT },
      onCancel: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      stillLoadingLabel: {
        optional: true,
        type_kind: 'TSStringKeyword',
        default: L('Still loading. This is taking longer than usual.'),
      },
      cancelLabel: { optional: true, type_kind: 'TSStringKeyword', default: L('Cancel') },
      // COR-2329: a block in a page's own placeholder that takes its group's "Still loading" line.
      holdsStatusLine: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      statusMarker: { optional: true, type_kind: 'TSTypeReference', default: L('bar') },
    },
    snippets: { children: s0(true), holds: s0(true) },
  },

  spotlight: {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      value: { optional: false, type_kind: 'TSUnionType', default: REQUIRED },
      status: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      statusLabel: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      caveatTone: { optional: true, type_kind: 'TSUnionType', default: L('warning') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: {
      caveat: s0(true),
      // COR-2329: the value's action, at the end of its first line ("Open Reviews ›").
      action: s0(true),
    },
  },

  spinner: {
    kind: 'literal',
    props: {
      size: { optional: true, type_kind: 'TSTypeReference', default: L('md') },
      label: { optional: true, type_kind: 'TSStringKeyword', default: L('Loading') },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  'statistic-group': {
    kind: 'intersection',
    html_attrs: 'HTMLAttributes',
    props: {
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      columns: { optional: true, type_kind: 'TSTypeReference', default: L('auto') },
      // `plain` (COR-2329): no frame, values a step smaller, for a stat under a Spotlight.
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      edge: { optional: true, type_kind: 'TSTypeReference', default: L('border') },
      size: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(false),
    },
  },

  'table-header-cell': {
    kind: 'intersection',
    html_attrs: 'HTMLThAttributes',
    props: {
      column: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      sortable: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      scope: { optional: true, type_kind: 'TSUnionType', default: L('col') },
      align: { optional: true, type_kind: 'TSUnionType', default: L('left') },
      sizing: { optional: true, type_kind: 'TSTypeReference', default: NO_DEFAULT },
      hideBelow: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      showOnly: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      label: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      class: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
    },
    snippets: { children: s0(false), actions: s0(true) },
  },

  textarea: {
    kind: 'intersection',
    html_attrs: 'HTMLTextareaAttributes',
    props: {
      id: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      value: { optional: true, type_kind: 'TSStringKeyword', default: B('') },
      onValueChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      label: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      error: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      rows: { optional: true, type_kind: 'TSNumberKeyword', default: L(4) },
      // `disabled` has no default in the destructure — it resolves through FormField
      // context (`field.disabled`), so the prop carries no literal default.
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      required: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      optional: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      maxlength: { optional: true, type_kind: 'TSNumberKeyword', default: NO_DEFAULT },
      variant: { optional: true, type_kind: 'TSTypeReference', default: L('default') },
      appearance: { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      countVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      size: { optional: true, type_kind: 'TSUnionType', default: L('md') },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  'theme-switch': {
    kind: 'literal',
    props: {
      id: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      value: { optional: true, type_kind: 'TSTypeReference', default: B('system') },
      onValueChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      label: { optional: true, type_kind: 'TSStringKeyword', default: L('Theme') },
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      'aria-invalid': { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      'aria-describedby': { optional: true, type_kind: 'TSUnionType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  toggle: {
    kind: 'literal',
    props: {
      id: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      // `checked` is declared as `$bindable(false)` — bindable, with a default that
      // applies when the prop is not bound. Encoded as `B(false)` so the contract
      // analyzer sees the bindable shape (matches the runtime $bindable wrapper).
      checked: { optional: true, type_kind: 'TSBooleanKeyword', default: B(false) },
      label: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      // `disabled` no longer defaults to `false` in the destructure — it resolves
      // through FormField context (`disabled ?? context?.disabled ?? false`), so
      // the prop carries no literal default.
      disabled: { optional: true, type_kind: 'TSBooleanKeyword', default: NO_DEFAULT },
      readonly: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      pending: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      description: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      descriptionVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      descriptionPlacement: { optional: true, type_kind: 'TSUnionType', default: L('inline') },
      nameDetail: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      mutating: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      onCheckedChangeRequest: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      onCheckedChange: { optional: true, type_kind: 'TSFunctionType', default: NO_DEFAULT },
      labelVisible: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      stateText: { optional: true, type_kind: 'TSTypeLiteral', default: NO_DEFAULT },
      name: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      value: { optional: true, type_kind: 'TSStringKeyword', default: L('on') },
      form: { optional: true, type_kind: 'TSStringKeyword', default: NO_DEFAULT },
      standalone: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      labelPosition: { optional: true, type_kind: 'TSUnionType', default: L('end') },
      controlHeight: { optional: true, type_kind: 'TSLiteralType', default: NO_DEFAULT },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {},
  },

  tooltip: {
    kind: 'literal',
    props: {
      text: { optional: false, type_kind: 'TSStringKeyword', default: REQUIRED },
      placement: { optional: true, type_kind: 'TSTypeReference', default: L('top') },
      describe: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      closeOnPress: { optional: true, type_kind: 'TSBooleanKeyword', default: L(true) },
      triggerRef: { optional: true, type_kind: 'TSUnionType', default: L(null) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(true),
    },
  },

  'visually-hidden': {
    kind: 'intersection',
    html_attrs: 'HTMLAnchorAttributes',
    props: {
      as: { optional: true, type_kind: 'TSTypeReference', default: L('span') },
      focusable: { optional: true, type_kind: 'TSBooleanKeyword', default: L(false) },
      class: { optional: true, type_kind: 'TSStringKeyword', default: L(undefined) },
    },
    snippets: {
      children: s0(false),
    },
  },
};
