import './styles/index.css';

// `bun scripts/generate-component-artifacts.ts` writes the region below from every
// `src/components/<name>/index.ts`, and its `--check` fails when the region is stale. Do not edit
// the region by hand; its rules are in `scripts/generate-root-registries.ts`.
// <generated:component-exports>
export { default as AccessGate } from '@lostgradient/access-gate/components/access-gate/index.ts';
export type {
  AccessGateLayout,
  AccessGateProps,
  AccessGateVariant,
} from '@lostgradient/access-gate/components/access-gate/index.ts';

export { default as AccordionItem } from './components/accordion-item/index.ts';
export type { AccordionItemProps } from './components/accordion-item/index.ts';

export { default as Accordion } from './components/accordion/index.ts';
export type { AccordionContext, AccordionProps } from './components/accordion/index.ts';

export { default as ActionRow } from '@lostgradient/action-row/components/action-row/index.ts';
export type {
  ActionRowCurrentValue,
  ActionRowProps,
  ActionRowSelectedState,
} from '@lostgradient/action-row/components/action-row/index.ts';

export { default as Alert } from '@lostgradient/alert/components/alert/index.ts';
export type { AlertProps, AlertVariant } from '@lostgradient/alert/components/alert/index.ts';

export { default as AlertDialog } from './components/alert-dialog/index.ts';
export type { AlertDialogProps } from './components/alert-dialog/index.ts';

export { default as AppBar } from './components/app-bar/index.ts';
export type {
  AppBarAction,
  AppBarBackAction,
  AppBarHeadingLevel,
  AppBarProps,
} from './components/app-bar/index.ts';

export { default as ApprovalCard } from './components/approval-card/index.ts';
export type {
  ApprovalCardCallbacks,
  ApprovalCardHeadingLevel,
  ApprovalCardLayout,
  ApprovalCardProps,
  ApprovalCardSchemaProps,
  ApprovalFact,
  ApprovalFailure,
  ApprovalOperation,
  ApprovalOperationKind,
  ApprovalResolution,
  ApprovalResolutionDecision,
  ApprovalResolving,
  ApprovalSandbox,
  ApprovalState,
  ApprovalTool,
  ApprovalToolRisk,
} from './components/approval-card/index.ts';

export { default as ApprovalGroup } from '@lostgradient/approval-group/components/approval-group/index.ts';
export type { ApprovalGroupProps } from '@lostgradient/approval-group/components/approval-group/index.ts';

export { default as AreaChart } from './components/area-chart/index.ts';
export type {
  ChartDataTableVisibility as AreaChartDataTableVisibility,
  AreaChartProps,
  AreaChartSchemaProps,
} from './components/area-chart/index.ts';

export { default as ArticleCard } from './components/article-card/index.ts';
export type {
  ArticleCardAuthor,
  ArticleCardHeadingLevel,
  ArticleCardImage,
  ArticleCardLayout,
  ArticleCardProps,
} from './components/article-card/index.ts';

export { default as ArticleHeader } from './components/article-header/index.ts';
export type {
  ArticleHeaderAlign,
  ArticleHeaderAuthor,
  ArticleHeaderHeadingLevel,
  ArticleHeaderImage,
  ArticleHeaderProps,
  ArticleHeaderTag,
} from './components/article-header/index.ts';

export { default as AttemptsIndicator } from '@lostgradient/attempts-indicator/components/attempts-indicator/index.ts';
export type {
  AttemptsIndicatorLayout,
  AttemptsIndicatorProps,
  AttemptsIndicatorTone,
} from '@lostgradient/attempts-indicator/components/attempts-indicator/index.ts';

export { default as Autocomplete } from './components/autocomplete/index.ts';
export type {
  AutocompleteProps,
  AutocompleteSchemaProps,
  AutocompleteSuggestion,
  AutocompleteSuggestionSource,
  AutocompleteSuggestionSourceContext,
} from './components/autocomplete/index.ts';

export { default as AspectRatio } from '@lostgradient/aspect-ratio/components/aspect-ratio/index.ts';
export type {
  AspectRatioElement,
  AspectRatioOverflow,
  AspectRatioProps,
} from '@lostgradient/aspect-ratio/components/aspect-ratio/index.ts';

export { default as AudioPlayer } from './components/audio-player/index.ts';
export type { AudioPlayerProps } from './components/audio-player/index.ts';

export { default as Avatar } from './components/avatar/index.ts';
export type { AvatarProps, AvatarShape, AvatarSize } from './components/avatar/index.ts';

export { default as AvatarGroup } from './components/avatar-group/index.ts';
export type {
  AvatarGroupItem,
  AvatarGroupProps,
  AvatarGroupZOrder,
} from './components/avatar-group/index.ts';

export { default as Badge } from './components/badge/index.ts';
export type {
  BadgeProps,
  BadgeSeverity,
  BadgeSize,
  BadgeSubscriptionState,
  BadgeVariant,
} from './components/badge/index.ts';

export { default as Backdrop } from '@lostgradient/backdrop/components/backdrop/index.ts';
export type { BackdropProps } from '@lostgradient/backdrop/components/backdrop/index.ts';

export { default as BadgeGroup } from './components/badge-group/index.ts';
export type {
  BadgeGroupPlacement,
  BadgeGroupProps,
  BadgeGroupSize,
  BadgeGroupTone,
} from './components/badge-group/index.ts';

export {
  BANNER_BACK_ONLINE_COPY,
  BANNER_MAX_ATTEMPTS,
  BANNER_PRESETS,
  default as Banner,
  bannerPresetCopy,
  formatBannerAsOf,
} from './components/banner/index.ts';
export type {
  BannerPreset,
  BannerPresetCopy,
  BannerPresetFacts,
  BannerProps,
  BannerVariant,
} from './components/banner/index.ts';

export { default as BarChart } from './components/bar-chart/index.ts';
export type {
  ChartDataTableVisibility as BarChartDataTableVisibility,
  BarChartProps,
  BarChartSchemaProps,
} from './components/bar-chart/index.ts';

export { default as Breadcrumbs } from './components/breadcrumbs/index.ts';
export type { BreadcrumbItem, BreadcrumbsProps } from './components/breadcrumbs/index.ts';

export { default as Button } from './components/button/index.ts';
export type { ButtonProps, ButtonSize, ButtonVariant } from './components/button/index.ts';

export { default as ButtonGroup } from './components/button-group/index.ts';
export type { ButtonGroupOrientation, ButtonGroupProps } from './components/button-group/index.ts';

export { default as Callout } from '@lostgradient/callout/components/callout/index.ts';
export type {
  CalloutProps,
  CalloutSemantic,
  CalloutVariant,
} from '@lostgradient/callout/components/callout/index.ts';

export { default as Calendar } from '@lostgradient/calendar/components/calendar/index.ts';
export type { CalendarProps } from '@lostgradient/calendar/components/calendar/index.ts';

export { default as CallToAction } from './components/call-to-action/index.ts';
export type {
  CallToActionHeadingLevel,
  CallToActionLayout,
  CallToActionProps,
  CallToActionTone,
} from './components/call-to-action/index.ts';

export { default as Card } from '@lostgradient/card/components/card/index.ts';
export type {
  CardEdge,
  CardMediaPosition,
  CardPadding,
  CardProps,
  CardSurfaceTone,
  CardTone,
  CardVariant,
} from '@lostgradient/card/components/card/index.ts';

export { default as Carousel } from './components/carousel/index.ts';
export type {
  CarouselControlLabel,
  CarouselProps,
  CarouselSlide,
  CarouselSlideContent,
  CarouselSlideContext,
} from './components/carousel/index.ts';

export { default as ChoiceGrid } from './components/choice-grid/index.ts';
export type {
  ChoiceGridColumns,
  ChoiceGridContext,
  ChoiceGridProps,
  ChoiceGridSize,
  ChoiceGridVariant,
} from './components/choice-grid/index.ts';

export { default as ChoiceGridItem } from './components/choice-grid-item/index.ts';
export type {
  ChoiceGridItemProps,
  ChoiceGridItemState,
} from './components/choice-grid-item/index.ts';

export { default as Chip } from './components/chip/index.ts';
export type {
  ChipDensity,
  ChipDisplayProps,
  ChipMode,
  ChipProps,
  ChipRemovableProps,
  ChipSize,
  ChipToggleProps,
  ChipVariant,
} from './components/chip/index.ts';

export { default as Checkbox } from './components/checkbox/index.ts';
export type { CheckboxProps } from './components/checkbox/index.ts';

export { default as CheckboxGroup } from '@lostgradient/checkbox-group/components/checkbox-group/index.ts';
export type { CheckboxGroupProps } from '@lostgradient/checkbox-group/components/checkbox-group/index.ts';

export { default as ClickAwayListener } from '@lostgradient/click-away-listener/components/click-away-listener/index.ts';
export type { ClickAwayListenerProps } from '@lostgradient/click-away-listener/components/click-away-listener/index.ts';

export { default as CodeBlock } from './components/code-block/index.ts';
export type {
  CodeBlockAnnotation,
  CodeBlockAnnotationTone,
  CodeBlockProps,
} from './components/code-block/index.ts';

export { default as Collapsible } from '@lostgradient/collapsible/components/collapsible/index.ts';
export type {
  CollapsibleProps,
  CollapsibleTriggerState,
  CollapsibleVariant,
} from '@lostgradient/collapsible/components/collapsible/index.ts';

export { default as ColorField } from './components/color-field/index.ts';
export type {
  ColorFieldFormat,
  ColorFieldOutputFormat,
  ColorFieldProps,
} from './components/color-field/index.ts';

export { default as ColorPicker } from './components/color-picker/index.ts';
export type { ColorPickerFormat, ColorPickerProps } from './components/color-picker/index.ts';

export { default as ColorSwatchPicker } from '@lostgradient/color-swatch-picker/components/color-swatch-picker/index.ts';
export type {
  ColorSwatch,
  ColorSwatchPickerProps,
} from '@lostgradient/color-swatch-picker/components/color-swatch-picker/index.ts';

export { default as Combobox } from './components/combobox/index.ts';
export type {
  ComboboxFooterContext,
  ComboboxLoadError,
  ComboboxOption,
  ComboboxPresentation,
  ComboboxProps,
} from './components/combobox/index.ts';

export { default as CommandItem } from './components/command-item/index.ts';
export type { CommandItemProps } from './components/command-item/index.ts';

export { default as CommandMenu, detectTrigger } from './components/command-menu/index.ts';
export type {
  CommandMenuCaretSource,
  CommandMenuCompletion,
  CommandMenuProps,
  CommandMenuSelection,
  CommandMenuState,
  CommandMenuTriggerMatch,
} from './components/command-menu/index.ts';

export { default as CommandPalette } from './components/command-palette/index.ts';
export type { CommandPaletteProps } from './components/command-palette/index.ts';

export { default as ConfirmDialog } from './components/confirm-dialog/index.ts';
export type { ConfirmDialogProps } from './components/confirm-dialog/index.ts';

export { default as ConnectionIndicator } from '@lostgradient/connection-indicator/components/connection-indicator/index.ts';
export type {
  ConnectionIndicatorProps,
  ConnectionIndicatorSchemaProps,
  ConnectionIndicatorStatus,
} from '@lostgradient/connection-indicator/components/connection-indicator/index.ts';

export { default as ContactMethods } from './components/contact-methods/index.ts';
export type {
  ContactMethodItem,
  ContactMethodsHeadingLevel,
  ContactMethodsLayout,
  ContactMethodsProps,
} from './components/contact-methods/index.ts';

export { default as Container } from '@lostgradient/container/components/container/index.ts';
export type {
  ContainerElement,
  ContainerMaxWidth,
  ContainerProps,
} from '@lostgradient/container/components/container/index.ts';

export { default as ContextMenu } from './components/context-menu/index.ts';
export type { ContextMenuProps } from './components/context-menu/index.ts';

export { default as ContextMenuTrigger } from './components/context-menu-trigger/index.ts';
export type { ContextMenuTriggerProps } from './components/context-menu-trigger/index.ts';

export { default as CopyButton } from './components/copy-button/index.ts';
export type { CopyButtonProps } from './components/copy-button/index.ts';

export { default as CopyableValue } from './components/copyable-value/index.ts';
export type { CopyableValueProps } from './components/copyable-value/index.ts';

export { default as DataList } from './components/data-list/index.ts';
export type { DataListGroup, DataListProps } from './components/data-list/index.ts';

export {
  default as DataGrid,
  parseDelimitedText,
  resolveDelimitedTextColumnKeys,
} from './components/data-grid/index.ts';
export type {
  DataGridCellContext,
  DataGridColumnDef,
  DataGridColumnPin,
  DataGridColumnPinning,
  DataGridColumnSizing,
  DataGridDensity,
  DataGridProps,
  DataGridSelectionMode,
  DataGridSelectionModel,
  DelimitedTextRow,
  ParseDelimitedTextOptions,
  ParsedDelimitedText,
} from './components/data-grid/index.ts';

export { default as DataTable } from './components/data-table/index.ts';
export type {
  DataTableCellContext,
  DataTableColumn,
  DataTableProps,
  DataTableRow,
  DataTableRowContext,
  DataTableSelectionMode,
} from './components/data-table/index.ts';

export { default as DatePicker } from './components/date-picker/index.ts';
export type { DatePickerGranularity, DatePickerProps } from './components/date-picker/index.ts';

export { default as DateRangeField } from './components/date-range-field/index.ts';
export type {
  DateRangeDatePreset,
  DateRangeFieldProps,
  DateRangeGranularity,
  DateRangeValue,
} from './components/date-range-field/index.ts';

export { default as DecisionDeck } from './components/decision-deck/index.ts';
export type {
  DecisionDeckDecision,
  DecisionDeckItem,
  DecisionDeckOutcome,
  DecisionDeckProps,
} from './components/decision-deck/index.ts';

export { default as DescriptionList } from './components/description-list/index.ts';
export type {
  DescriptionListDefinition,
  DescriptionListEditable,
  DescriptionListEditorContext,
  DescriptionListFormattedValue,
  DescriptionListIdentifier,
  DescriptionListItem,
  DescriptionListProps,
  DescriptionListTags,
  DescriptionListTimestamp,
  DescriptionListVariant,
} from './components/description-list/index.ts';

export { default as DiffStatistics } from '@lostgradient/diff-statistics/components/diff-statistics/index.ts';
export type {
  DiffStatisticsDensity,
  DiffStatisticsProps,
  DiffStatisticsVariant,
} from '@lostgradient/diff-statistics/components/diff-statistics/index.ts';

export { default as DisclosureTrigger } from '@lostgradient/disclosure-trigger/components/disclosure-trigger/index.ts';
export type { DisclosureTriggerProps } from '@lostgradient/disclosure-trigger/components/disclosure-trigger/index.ts';

export { default as Divider } from '@lostgradient/divider/components/divider/index.ts';
export type {
  DividerLabelAlign,
  DividerOrientation,
  DividerProps,
  DividerTone,
} from '@lostgradient/divider/components/divider/index.ts';

export { default as DockedActionBar } from './components/docked-action-bar/index.ts';
export type {
  DockedActionBarProps,
  DockedActionBarVariant,
} from './components/docked-action-bar/index.ts';

export { default as Drawer } from './components/drawer/index.ts';
export type {
  DrawerDetent,
  DrawerPlacement,
  DrawerProps,
  DrawerSize,
} from './components/drawer/index.ts';

export { default as DropZone } from './components/drop-zone/index.ts';
export type { DropZoneProps } from './components/drop-zone/index.ts';

export { default as Dropdown } from './components/dropdown/index.ts';
export type {
  DropdownContext,
  DropdownPlacement,
  DropdownProps,
} from './components/dropdown/index.ts';

export { default as DropdownItem } from './components/dropdown-item/index.ts';
export type {
  DropdownItemAnchorProps,
  DropdownItemButtonProps,
  DropdownItemProps,
  DropdownItemVariant,
} from './components/dropdown-item/index.ts';

export { default as DropdownGroup } from './components/dropdown-group/index.ts';
export type { DropdownGroupProps } from './components/dropdown-group/index.ts';

export { default as DropdownLabel } from './components/dropdown-label/index.ts';
export type { DropdownLabelProps } from './components/dropdown-label/index.ts';

export { default as DropdownMenu } from './components/dropdown-menu/index.ts';
export type { DropdownMenuProps } from './components/dropdown-menu/index.ts';

export { default as DropdownSeparator } from './components/dropdown-separator/index.ts';
export type { DropdownSeparatorProps } from './components/dropdown-separator/index.ts';

export { default as DropdownTrigger } from './components/dropdown-trigger/index.ts';
export type { DropdownTriggerProps } from './components/dropdown-trigger/index.ts';

export {
  DURATION_UNITS,
  default as DurationField,
  durationUnitFor,
  fromMilliseconds,
  toMilliseconds,
} from './components/duration-field/index.ts';
export type { DurationFieldProps, DurationUnit } from './components/duration-field/index.ts';

export { default as EmptyState } from './components/empty-state/index.ts';
export type {
  EmptyStateAction,
  EmptyStateKind,
  EmptyStateProps,
} from './components/empty-state/index.ts';

export { default as ErrorState } from './components/error-state/index.ts';
export type {
  ErrorStateProps,
  ErrorStateRetryVariant,
  ErrorStateSize,
  ErrorStateTone,
  ErrorStateVariant,
} from './components/error-state/index.ts';

export { default as EventCalendar } from './components/event-calendar/index.ts';
export type {
  EventCalendarEvent,
  EventCalendarProps,
  EventCalendarTone,
} from './components/event-calendar/index.ts';

export { default as Faq } from './components/faq/index.ts';
export type {
  FaqColumns,
  FaqHeadingLevel,
  FaqItem,
  FaqLayout,
  FaqPresentation,
  FaqProps,
} from './components/faq/index.ts';

export { default as FeatureList } from './components/feature-list/index.ts';
export type {
  FeatureListColumns,
  FeatureListHeadingLevel,
  FeatureListIconStyle,
  FeatureListItem,
  FeatureListPresentation,
  FeatureListProps,
} from './components/feature-list/index.ts';

export { default as FeaturedIcon } from './components/featured-icon/index.ts';
export type {
  FeaturedIconAppearance,
  FeaturedIconProps,
  FeaturedIconShape,
  FeaturedIconSize,
  FeaturedIconTone,
} from './components/featured-icon/index.ts';

export { default as FilterBar } from './components/filter-bar/index.ts';
export type {
  AppliedFilter,
  ChoiceFacet,
  CustomFacet,
  FacetDefinition,
  FacetOption,
  FilterBarLayout,
  FilterBarProps,
  FilterSegment,
  SelectFacet,
  ToggleFacet,
  ToggleFacetTone,
} from './components/filter-bar/index.ts';

export { default as FeedBoundary } from './components/feed-boundary/index.ts';
export type { FeedBoundaryProps } from './components/feed-boundary/index.ts';

export { default as FeedEvent } from './components/feed-event/index.ts';
export type {
  FeedEventProps,
  FeedEventTone,
  FeedEventVariant,
} from './components/feed-event/index.ts';

export { default as Feed } from './components/feed/index.ts';
export type {
  FeedConnectionState,
  FeedListProps,
  FeedLogProps,
  FeedProps,
} from './components/feed/index.ts';

export { default as FloatingAction } from '@lostgradient/floating-action/components/floating-action/index.ts';
export type {
  FloatingActionProps,
  FloatingActionShape,
  FloatingActionSize,
  FloatingActionVariant,
} from '@lostgradient/floating-action/components/floating-action/index.ts';

export { default as FileUpload } from './components/file-upload/index.ts';
export type {
  FileUploadEntry,
  FileUploadProps,
  FileUploadRejection,
  FileUploadRejectionReason,
  FileUploadStatus,
  FileUploadVariant,
  RejectedFile,
} from './components/file-upload/index.ts';

export {
  default as FocusTrap,
  createFocusTrap,
} from '@lostgradient/focus-trap/components/focus-trap/index.ts';
export type {
  FocusTrapOptions,
  FocusTrapProps,
} from '@lostgradient/focus-trap/components/focus-trap/index.ts';

export { default as FormActions } from './components/form-actions/index.ts';
export type { FormActionsProps } from './components/form-actions/index.ts';

export { default as Form, focusFirstProblem } from '@lostgradient/form/components/form/index.ts';
export type { FormProps, FormSubmitContext } from '@lostgradient/form/components/form/index.ts';

export { default as FormField } from '@lostgradient/form-field/components/form-field/index.ts';
export type {
  FormFieldManaged,
  FormFieldProps,
} from '@lostgradient/form-field/components/form-field/index.ts';

export { default as FormSection } from '@lostgradient/form-section/components/form-section/index.ts';
export type {
  FormSectionHeadingLevel,
  FormSectionProps,
} from '@lostgradient/form-section/components/form-section/index.ts';

export { default as Footer } from '@lostgradient/footer/components/footer/index.ts';
export type {
  FooterGroup,
  FooterLayout,
  FooterLink,
  FooterProps,
  FooterSocialLink,
} from '@lostgradient/footer/components/footer/index.ts';

export { default as Grid } from '@lostgradient/grid/components/grid/index.ts';
export type { GridColumns, GridProps } from '@lostgradient/grid/components/grid/index.ts';

export { default as GridItem } from '@lostgradient/grid/components/grid-item/index.ts';
export type { GridItemProps } from '@lostgradient/grid/components/grid-item/index.ts';

export { default as GroupedList } from './components/grouped-list/index.ts';
export type { GroupedListProps } from './components/grouped-list/index.ts';

export { default as GroupedListItem } from './components/grouped-list-item/index.ts';
export type {
  GroupedListItemAction,
  GroupedListItemLeadingKind,
  GroupedListItemLines,
  GroupedListItemProps,
  GroupedListItemUrgency,
} from './components/grouped-list-item/index.ts';

export { default as GridList, createListSelection } from './components/grid-list/index.ts';
export type { GridListProps } from './components/grid-list/index.ts';

export { default as GridListItem } from './components/grid-list-item/index.ts';
export type { GridListItemProps } from './components/grid-list-item/index.ts';

export { default as HoverCard } from './components/hover-card/index.ts';
export type { HoverCardPlacement, HoverCardProps } from './components/hover-card/index.ts';

export { default as ImageCompare } from './components/image-compare/index.ts';
export type {
  ImageCompareImage,
  ImageCompareMode,
  ImageCompareOffset,
  ImageCompareProps,
} from './components/image-compare/index.ts';

export { default as Image } from '@lostgradient/image/components/image/index.ts';
export type {
  ImageFit,
  ImageProps,
  ImageSize,
} from '@lostgradient/image/components/image/index.ts';

export { default as Input } from './components/input/index.ts';
export type { InputProps, InputType, InputVariant } from './components/input/index.ts';

export { default as Inspector } from './components/inspector/index.ts';
export type { InspectorProps } from './components/inspector/index.ts';

export { default as InspectorRow } from './components/inspector-row/index.ts';
export type {
  InspectorRowEditorContext,
  InspectorRowKind,
  InspectorRowOption,
  InspectorRowProps,
  InspectorRowValue,
} from './components/inspector-row/index.ts';

export { default as InlineLoading } from './components/inline-loading/index.ts';
export type { InlineLoadingProps, InlineLoadingStatus } from './components/inline-loading/index.ts';

export { default as JsonEditor } from './components/json-editor/index.ts';
export type {
  JsonEditorDiagnostic,
  JsonEditorProps,
  JsonEditorSchema,
} from './components/json-editor/index.ts';

export { default as JsonSchemaEditor } from './components/json-schema-editor/index.ts';
export type {
  JsonSchemaDraft,
  JsonSchemaEditorChangeEvent,
  JsonSchemaEditorMode,
  JsonSchemaEditorProps,
  JsonSchemaEditorRevertEvent,
  JsonSchemaEditorView,
  JsonSchemaKnownDraft,
  JsonSchemaTypeName,
  JsonSchemaValidationError,
  JsonSchemaValidationResult,
  JsonSchemaValidationStatus,
  JsonSchemaValue,
} from './components/json-schema-editor/index.ts';

export { default as InvocationRuleBuilder } from './components/invocation-rule-builder/index.ts';
export type {
  InvocationRule,
  InvocationRuleAction,
  InvocationRuleBuilderMode,
  InvocationRuleBuilderProps,
  InvocationRuleBuilderSchemaProps,
  InvocationRuleChange,
  InvocationRuleCondition,
  InvocationRuleConditionChange,
  InvocationRuleConditionsOnlyOperator,
  InvocationRuleFieldType,
  InvocationRuleOption,
  InvocationRuleValueChoice,
} from './components/invocation-rule-builder/index.ts';

export { default as JobListing } from './components/job-listing/index.ts';
export type {
  JobListingGroupBy,
  JobListingHeadingLevel,
  JobListingItem,
  JobListingProps,
} from './components/job-listing/index.ts';

export { default as JsonDiffViewer } from './components/json-diff-viewer/index.ts';
export type { JsonDiffViewerProps } from './components/json-diff-viewer/index.ts';

export { default as JsonViewer } from '@lostgradient/json-viewer/components/json-viewer/index.ts';
export type { JsonViewerProps } from '@lostgradient/json-viewer/components/json-viewer/index.ts';

export { default as CapabilityGate } from '@lostgradient/capability-gate/components/capability-gate/index.ts';
export type {
  CapabilityGateProps,
  CapabilityGateState,
  CapabilityGateVariant,
} from '@lostgradient/capability-gate/components/capability-gate/index.ts';

export { default as KanbanBoard } from './components/kanban-board/index.ts';
export type {
  KanbanBoardCardContext,
  KanbanBoardCardMoveChange,
  KanbanBoardChange,
  KanbanBoardCollapseChange,
  KanbanBoardColumn,
  KanbanBoardColumnContext,
  KanbanBoardColumnMoveChange,
  KanbanBoardProps,
} from './components/kanban-board/index.ts';

export { default as KeyFacts } from './components/key-facts/index.ts';
export type { KeyFact, KeyFactsProps } from './components/key-facts/index.ts';

export { default as WeekSchedule } from '@lostgradient/week-schedule/components/week-schedule/index.ts';
export type {
  WeekScheduleDay,
  WeekScheduleProps,
} from '@lostgradient/week-schedule/components/week-schedule/index.ts';

export { default as MapMarker } from '@lostgradient/map-marker/components/map-marker/index.ts';
export type {
  MapMarkerProps,
  MapMarkerState,
} from '@lostgradient/map-marker/components/map-marker/index.ts';

export { default as Markdown, preloadMarkdownPipeline } from './components/markdown/index.ts';
export type {
  MarkdownNode,
  MarkdownNodeOverride,
  MarkdownProps,
} from './components/markdown/index.ts';

export { default as MapLegend } from './components/map-legend/index.ts';
export type { MapLegendItem, MapLegendProps } from './components/map-legend/index.ts';

export { default as Kbd } from '@lostgradient/kbd/components/kbd/index.ts';
export type { KbdProps, KbdSize } from '@lostgradient/kbd/components/kbd/index.ts';

export { default as KeyboardShortcuts } from './components/keyboard-shortcuts/index.ts';
export type {
  KeyboardShortcutEntry,
  KeyboardShortcutGroup,
  KeyboardShortcutsProps,
} from './components/keyboard-shortcuts/index.ts';

export { default as Label } from '@lostgradient/label/components/label/index.ts';
export type { LabelProps } from '@lostgradient/label/components/label/index.ts';

export { default as Link } from '@lostgradient/link/components/link/index.ts';
export type {
  LinkColor,
  LinkProps,
  LinkUnderline,
  LinkVariant,
} from '@lostgradient/link/components/link/index.ts';

export { default as LineChart } from './components/line-chart/index.ts';
export type {
  ChartDataTableVisibility as LineChartDataTableVisibility,
  LineChartProps,
  LineChartSchemaProps,
} from './components/line-chart/index.ts';

export { default as LocaleProvider } from '@lostgradient/locale-provider/components/locale-provider/index.ts';
export type {
  LocaleProviderProps,
  TextDirection,
} from '@lostgradient/locale-provider/components/locale-provider/index.ts';

export { default as LogoCloud } from './components/logo-cloud/index.ts';
export type {
  LogoCloudAlign,
  LogoCloudColumns,
  LogoCloudLayout,
  LogoCloudLogo,
  LogoCloudProps,
} from './components/logo-cloud/index.ts';

export { LIST_DETAIL_SHORTCUTS, default as ListDetail } from './components/list-detail/index.ts';
export type {
  ListDetailListBodyContext,
  ListDetailProps,
  ListDetailRowContext,
  ListDetailSelectionChange,
  ListDetailSelectionLocation,
  ListDetailShortcut,
  ListDetailStorage,
} from './components/list-detail/index.ts';

export { default as LoadMore } from './components/load-more/index.ts';
export type { LoadMoreProps, LoadMoreVariant } from './components/load-more/index.ts';

export { default as Marquee } from '@lostgradient/marquee/components/marquee/index.ts';
export type {
  MarqueeDirection,
  MarqueeProps,
} from '@lostgradient/marquee/components/marquee/index.ts';

export { default as MegaMenu } from '@lostgradient/mega-menu/components/mega-menu/index.ts';
export type {
  MegaMenuItem,
  MegaMenuLink,
  MegaMenuProps,
  MegaMenuSection,
  MegaMenuViewportPlacement,
} from '@lostgradient/mega-menu/components/mega-menu/index.ts';

export { default as MenuBar } from './components/menu-bar/index.ts';
export type {
  MenuBarEntry,
  MenuBarItem,
  MenuBarItemVariant,
  MenuBarLabel,
  MenuBarMenu,
  MenuBarProps,
  MenuBarSeparator,
  MenuBarSubmenu,
  MenuBarSubmenuEntry,
} from './components/menu-bar/index.ts';

export { default as Message } from '@lostgradient/message/components/message/index.ts';
export type { MessageProps, MessageRole } from '@lostgradient/message/components/message/index.ts';

export { default as Meter } from '@lostgradient/meter/components/meter/index.ts';
export type {
  MeterProps,
  MeterRemainder,
  MeterSegment,
  MeterSize,
  MeterState,
  MeterVerdict,
  MeterVerdictLevel,
} from '@lostgradient/meter/components/meter/index.ts';

export { default as MatrixChart } from './components/matrix-chart/index.ts';
export type {
  ChartDataTableVisibility as MatrixChartDataTableVisibility,
  MatrixChartProps,
  MatrixChartSchemaProps,
  MatrixColorScale,
} from './components/matrix-chart/index.ts';

export { default as Masonry } from '@lostgradient/masonry/components/masonry/index.ts';
export type { MasonryProps } from '@lostgradient/masonry/components/masonry/index.ts';

export { default as Modal } from './components/modal/index.ts';
export type { ModalProps } from './components/modal/index.ts';

export { default as MultiSelect } from './components/multi-select/index.ts';
export type {
  MultiSelectDirection,
  MultiSelectItem,
  MultiSelectProps,
  MultiSelectSelectionFeedback,
} from './components/multi-select/index.ts';

export { default as NavigationBar } from './components/navigation-bar/index.ts';
export type {
  NavigationBarItemsContext,
  NavigationBarLabelVisibility,
  NavigationBarMenuTogglePlacement,
  NavigationBarPlacement,
  NavigationBarProps,
  NavigationBarToggleAttributes,
  NavigationVariant,
} from './components/navigation-bar/index.ts';

export {
  default as Portal,
  createPortalAttachment,
  invalidatePortalDirection,
  isRedispatchedPortaledEvent,
} from '@lostgradient/portal/components/portal/index.ts';
export type {
  PortalAttachmentOptions,
  PortalProps,
} from '@lostgradient/portal/components/portal/index.ts';

export { default as NavigationItem } from '@lostgradient/navigation-item/components/navigation-item/index.ts';
export type { NavigationItemProps } from '@lostgradient/navigation-item/components/navigation-item/index.ts';

export { default as NewsletterSignup } from './components/newsletter-signup/index.ts';
export type {
  NewsletterSignupLayout,
  NewsletterSignupProps,
} from './components/newsletter-signup/index.ts';

export { default as NumberInput } from './components/number-input/index.ts';
export type { NumberInputProps } from './components/number-input/index.ts';

export { default as Pagination } from '@lostgradient/pagination/components/pagination/index.ts';
export type { PaginationProps } from '@lostgradient/pagination/components/pagination/index.ts';

export { default as PageHeader } from './components/page-header/index.ts';
export type {
  PageHeaderHeadingLevel,
  PageHeaderOverflowAction,
  PageHeaderProps,
  PageHeaderTone,
  PageHeaderVariant,
} from './components/page-header/index.ts';

export {
  default as PayloadInspector,
  readSecretPaths,
} from './components/payload-inspector/index.ts';
export type {
  PayloadInspectorField,
  PayloadInspectorProps,
  PayloadInspectorSchemaProps,
  PayloadInspectorSchemaValue,
  PayloadInspectorView,
} from './components/payload-inspector/index.ts';

export { default as PermissionMatrix } from '@lostgradient/permission-matrix/components/permission-matrix/index.ts';
export type {
  PermissionMatrixAxisItem,
  PermissionMatrixCellState,
  PermissionMatrixProps,
  PermissionMatrixSchemaProps,
  PermissionMatrixStateLabels,
} from '@lostgradient/permission-matrix/components/permission-matrix/index.ts';

export { default as PersonCard } from './components/person-card/index.ts';
export type {
  PersonCardAlign,
  PersonCardHeadingLevel,
  PersonCardLayout,
  PersonCardLink,
  PersonCardMedia,
  PersonCardProps,
} from './components/person-card/index.ts';

export { default as PhoneInput } from './components/phone-input/index.ts';
export type {
  PhoneInputChange,
  PhoneInputCountryCode,
  PhoneInputCountryOption,
  PhoneInputProps,
  PhoneInputReason,
} from './components/phone-input/index.ts';

export { default as PinInput } from '@lostgradient/pin-input/components/pin-input/index.ts';
export type {
  PinInputMode,
  PinInputProps,
} from '@lostgradient/pin-input/components/pin-input/index.ts';

export { default as PolicyLock } from './components/policy-lock/index.ts';
export type { PolicyLockProps } from './components/policy-lock/index.ts';

export { default as Popover } from './components/popover/index.ts';
export type {
  PopoverFocusManagement,
  PopoverPlacement,
  PopoverProps,
  PopoverRole,
  PopoverWidthMode,
} from './components/popover/index.ts';

export { default as PricingCard } from './components/pricing-card/index.ts';
export type { PricingCardProps } from './components/pricing-card/index.ts';

export { default as PricingComparison } from './components/pricing-comparison/index.ts';
export type {
  PricingComparisonCallToAction,
  PricingComparisonFeature,
  PricingComparisonGroup,
  PricingComparisonProps,
  PricingComparisonTier,
  PricingComparisonValue,
} from './components/pricing-comparison/index.ts';

export { default as PreviewPanel } from '@lostgradient/preview-panel/components/preview-panel/index.ts';
export type {
  PreviewPanelProps,
  PreviewPanelStatus,
} from '@lostgradient/preview-panel/components/preview-panel/index.ts';

export { default as ParameterField } from './components/parameter-field/index.ts';
export type {
  ParameterFieldEditorState,
  ParameterFieldProps,
} from './components/parameter-field/index.ts';

export { default as Progress } from '@lostgradient/progress/components/progress/index.ts';
export type {
  ProgressProps,
  ProgressSize,
  ProgressVariant,
} from '@lostgradient/progress/components/progress/index.ts';

export { default as QrCode } from '@lostgradient/qr-code/components/qr-code/index.ts';
export type {
  QrCodeErrorCorrectionLevel,
  QrCodeProps,
} from '@lostgradient/qr-code/components/qr-code/index.ts';

export { default as RadioGroup } from '@lostgradient/radio-group/components/radio-group/index.ts';
export type {
  RadioGroupContext,
  RadioGroupProps,
  RadioProps,
} from '@lostgradient/radio-group/components/radio-group/index.ts';

export { default as Rating } from '@lostgradient/rating/components/rating/index.ts';
export type { RatingPrecision, RatingProps } from '@lostgradient/rating/components/rating/index.ts';

export { default as RunStepTimeline } from './components/run-step-timeline/index.ts';
export type {
  RunStep,
  RunStepBranchGroup,
  RunStepBranchLane,
  RunStepBranchLaneOutcome,
  RunStepDetail,
  RunStepLink,
  RunStepNote,
  RunStepStatus,
  RunStepTimelineEntry,
  RunStepTimelineFold,
  RunStepTimelineProps,
  RunStepTimelineSchemaBranchGroup,
  RunStepTimelineSchemaBranchLane,
  RunStepTimelineSchemaChildStep,
  RunStepTimelineSchemaEntry,
  RunStepTimelineSchemaGrandchildStep,
  RunStepTimelineSchemaGreatGrandchildStep,
  RunStepTimelineSchemaLaneStep,
  RunStepTimelineSchemaProps,
  RunStepTimelineSchemaStep,
  RunStepTimelineVariant,
} from './components/run-step-timeline/index.ts';

export { default as ResizablePanels } from '@lostgradient/resizable-panels/components/resizable-panels/index.ts';
export type {
  ResizablePanelDefinition,
  ResizablePanelRenderContext,
  ResizablePanelSize,
  ResizablePanelSizeState,
  ResizablePanelSizeUnit,
  ResizablePanelsCollapseTarget,
  ResizablePanelsOrientation,
  ResizablePanelsProps,
  ResizablePanelsResizeEvent,
  ResizablePanelsResizeReason,
} from '@lostgradient/resizable-panels/components/resizable-panels/index.ts';

export {
  RESTART_RETRY_MAXIMUM_SECONDS,
  default as RestartState,
  restartRetryDelaySeconds,
} from './components/restart-state/index.ts';
export type { RestartStatePhase, RestartStateProps } from './components/restart-state/index.ts';

export { default as RingChart } from './components/ring-chart/index.ts';
export type {
  RingChartGap,
  RingChartLegendPosition,
  RingChartProps,
  RingChartSchemaProps,
  RingChartSchemaSeries,
  RingChartSeries,
  RingChartSize,
  RingChartThickness,
} from './components/ring-chart/index.ts';

export {
  default as ScheduleBuilder,
  describeScheduleFields,
} from './components/schedule-builder/index.ts';
export type {
  ScheduleBuilderProps,
  ScheduleBuilderSchemaProps,
  ScheduleBuilderVariant,
  ScheduleFieldSummary,
  ScheduleFire,
  ScheduleIntervalUnit,
  SchedulePolicyOption,
  ScheduleRepeats,
  ScheduleValue,
  ScheduleValueSchema,
} from './components/schedule-builder/index.ts';

export {
  default as SchemaForm,
  readSchemaFormData,
  schemaFormFieldLabel,
  schemaFormInitialDraft,
  schemaHoldsConcealedField,
  validateSchemaFormValue,
} from './components/schema-form/index.ts';
export type {
  SchemaFormDraftChangeHandler,
  SchemaFormOutput,
  SchemaFormProps,
  SchemaFormSchema,
  SchemaFormSecretCopy,
  SchemaFormSecretKey,
  SchemaFormSecrets,
  SchemaFormSubmitHandler,
  SchemaFormVariant,
} from './components/schema-form/index.ts';

export { default as SchemaView } from './components/schema-view/index.ts';
export type { SchemaViewProps } from './components/schema-view/index.ts';

export { default as ScrollArea } from '@lostgradient/scroll-area/components/scroll-area/index.ts';
export type {
  ScrollAreaDirection,
  ScrollAreaElement,
  ScrollAreaProps,
} from '@lostgradient/scroll-area/components/scroll-area/index.ts';

export { default as SearchField } from './components/search-field/index.ts';
export type { SearchFieldProps } from './components/search-field/index.ts';

export { default as SecretValueField } from '@lostgradient/secret-value-field/components/secret-value-field/index.ts';
export type { SecretValueFieldProps } from '@lostgradient/secret-value-field/components/secret-value-field/index.ts';

export { default as Section } from '@lostgradient/section/components/section/index.ts';
export type {
  SectionAlign,
  SectionLevel,
  SectionProps,
  SectionSize,
} from '@lostgradient/section/components/section/index.ts';

export { default as SectionHeading } from '@lostgradient/section-heading/components/section-heading/index.ts';
export type {
  SectionHeadingLevel,
  SectionHeadingProps,
} from '@lostgradient/section-heading/components/section-heading/index.ts';

export { default as Segment } from './components/segment/index.ts';
export type { SegmentCurrentToken, SegmentProps } from './components/segment/index.ts';

export { default as SegmentedControl } from './components/segmented-control/index.ts';
export type { SegmentedControlProps } from './components/segmented-control/index.ts';

export { default as Select } from './components/select/index.ts';
export type {
  SelectGroup,
  SelectOption,
  SelectPresentation,
  SelectProps,
  SelectTone,
  SelectVariant,
  SelectWidth,
} from './components/select/index.ts';

export { default as SelectableRow } from '@lostgradient/selectable-row/components/selectable-row/index.ts';
export type {
  SelectableRowCurrentValue,
  SelectableRowDensity,
  SelectableRowLayout,
  SelectableRowProps,
  SelectableRowSchemaProps,
  SelectableRowSelectedState,
} from '@lostgradient/selectable-row/components/selectable-row/index.ts';

export { default as SelectionPopover } from './components/selection-popover/index.ts';
export type {
  SelectionPopoverPosition,
  SelectionPopoverProps,
} from './components/selection-popover/index.ts';

export { default as SettingRow } from './components/setting-row/index.ts';
export type { SettingRowProps, SettingRowStatus } from './components/setting-row/index.ts';

export { default as ShareCard } from './components/share-card/index.ts';
export type { ShareCardAction, ShareCardProps } from './components/share-card/index.ts';

export { default as ShortcutHint } from './components/shortcut-hint/index.ts';
export type { ShortcutHintProps } from './components/shortcut-hint/index.ts';

export { default as ShortcutField } from './components/shortcut-field/index.ts';
export type { ShortcutFieldProps } from './components/shortcut-field/index.ts';

export { default as SideNavigation } from './components/side-navigation/index.ts';
export type { SideNavigationProps } from './components/side-navigation/index.ts';

export { default as SideNavigationGroup } from './components/side-navigation-group/index.ts';
export type { SideNavigationGroupProps } from './components/side-navigation-group/index.ts';

export { default as SideNavigationItem } from './components/side-navigation-item/index.ts';
export type { SideNavigationItemProps } from './components/side-navigation-item/index.ts';

export {
  SIDEBAR_MOBILE_BREAKPOINT,
  SIDEBAR_MOBILE_MEDIA_QUERY,
  default as Sidebar,
} from './components/sidebar/index.ts';
export type { SidebarProps } from './components/sidebar/index.ts';

export {
  default as SortableList,
  SortableListEditorRow,
} from './components/sortable-list/index.ts';
export type {
  SortableListEditorRowProps,
  SortableListProps,
  SortableReorderMode,
} from './components/sortable-list/index.ts';

export { default as Skeleton } from './components/skeleton/index.ts';
export type {
  SkeletonProps,
  SkeletonStatusMarker,
  SkeletonVariant,
} from './components/skeleton/index.ts';

export { default as SkipLink } from './components/skip-link/index.ts';
export type { SkipLinkProps, SkipLinkSchemaProps } from './components/skip-link/index.ts';

export { default as Slider } from '@lostgradient/slider/components/slider/index.ts';
export type {
  SliderMode,
  SliderProps,
  SliderRangeProps,
  SliderSingleProps,
  SliderValue,
} from '@lostgradient/slider/components/slider/index.ts';

export {
  default as SourceDiffViewer,
  countPatchChanges,
  getSourceDiffFileLabel,
  getSourceDiffLineLabel,
  parseUnifiedPatch,
} from './components/source-diff-viewer/index.ts';
export type {
  SourceDiffAnnotationSelection,
  SourceDiffAnnotationSide,
  SourceDiffChangeCounts,
  SourceDiffFile,
  SourceDiffFileAnnotationContext,
  SourceDiffFileDescriptor,
  SourceDiffHunk,
  SourceDiffLine,
  SourceDiffLineAnnotationContext,
  SourceDiffLineKind,
  SourceDiffParseResult,
  SourceDiffViewerFocusResult,
  SourceDiffViewerProps,
  SourceDiffViewerRef,
  SourceDiffViewerVariant,
} from './components/source-diff-viewer/index.ts';

export { default as StackedListItem } from './components/stacked-list-item/index.ts';
export type {
  StackedListItemAction,
  StackedListItemDensity,
  StackedListItemGroupLayout,
  StackedListItemLeadingTone,
  StackedListItemPhoneActions,
  StackedListItemPhoneWidth,
  StackedListItemProps,
  StackedListItemStatusPlacement,
  StackedListItemTitleLines,
  StackedListItemTone,
} from './components/stacked-list-item/index.ts';

export { default as StackedSections } from '@lostgradient/stacked-sections/components/stacked-sections/index.ts';
export type {
  StackedSectionsContext,
  StackedSectionsProps,
} from '@lostgradient/stacked-sections/components/stacked-sections/index.ts';

export { default as StaleRegion } from '@lostgradient/stale-region/components/stale-region/index.ts';
export type { StaleRegionProps } from '@lostgradient/stale-region/components/stale-region/index.ts';

export { default as EdgeToEdgeList } from '@lostgradient/edge-to-edge-list/components/edge-to-edge-list/index.ts';
export type { EdgeToEdgeListProps } from '@lostgradient/edge-to-edge-list/components/edge-to-edge-list/index.ts';

export { default as Stack } from '@lostgradient/stack/components/stack/index.ts';
export type {
  StackAlign,
  StackDirection,
  StackJustify,
  StackProps,
} from '@lostgradient/stack/components/stack/index.ts';

export { default as Spectrogram } from './components/spectrogram/index.ts';
export type {
  ChartDataTableVisibility as SpectrogramDataTableVisibility,
  SpectrogramFrame,
  SpectrogramProps,
  SpectrogramSchemaProps,
} from './components/spectrogram/index.ts';

export { default as SpectrumChart } from './components/spectrum-chart/index.ts';
export type {
  SpectrumBin,
  ChartDataTableVisibility as SpectrumChartDataTableVisibility,
  SpectrumChartProps,
  SpectrumChartSchemaProps,
} from './components/spectrum-chart/index.ts';

export { default as Spinner } from '@lostgradient/spinner/components/spinner/index.ts';
export type {
  SpinnerProps,
  SpinnerSize,
  SpinnerVariant,
} from '@lostgradient/spinner/components/spinner/index.ts';

export { default as Spotlight } from './components/spotlight/index.ts';
export type { SpotlightProps } from './components/spotlight/index.ts';

export { default as SpeedDial } from './components/speed-dial/index.ts';
export type {
  SpeedDialContext,
  SpeedDialDirection,
  SpeedDialProps,
  SpeedDialSchemaProps,
} from './components/speed-dial/index.ts';

export { default as SpeedDialAction } from './components/speed-dial-action/index.ts';
export type {
  SpeedDialActionLabelPlacement,
  SpeedDialActionProps,
} from './components/speed-dial-action/index.ts';

export { default as Sparkbar } from './components/sparkbar/index.ts';
export type {
  SparkbarBarProps,
  SparkbarLineProps,
  SparkbarProps,
  SparkbarSize,
  SparkbarVariant,
} from './components/sparkbar/index.ts';

export { default as Steps } from '@lostgradient/steps/components/steps/index.ts';
export type {
  StepItem,
  StepItemState,
  StepsNarrowLayout,
  StepsOrientation,
  StepsProps,
  StepsVariant,
} from '@lostgradient/steps/components/steps/index.ts';

export { default as Statistic } from './components/statistic/index.ts';
export type {
  StatisticChange,
  StatisticChangeDirection,
  StatisticProps,
} from './components/statistic/index.ts';

export { default as StatisticGroup } from './components/statistic-group/index.ts';
export type {
  StatisticGroupColumns,
  StatisticGroupEdge,
  StatisticGroupProps,
  StatisticGroupSize,
  StatisticGroupVariant,
} from './components/statistic-group/index.ts';

export {
  default as StatusDot,
  statusDotWordTones,
  statusForStatusDotWord,
} from '@lostgradient/status-dot/components/status-dot/index.ts';
export type {
  StatusDotConnectionState,
  StatusDotProps,
  StatusDotSize,
  StatusDotStatus,
  StatusDotWord,
  StatusDotWordLabel,
  StatusDotWordTone,
} from '@lostgradient/status-dot/components/status-dot/index.ts';

export { default as Surface } from '@lostgradient/surface/components/surface/index.ts';
export type { SurfaceProps, SurfaceTone } from '@lostgradient/surface/components/surface/index.ts';

export { default as Tab } from './components/tab/index.ts';
export type { TabProps } from './components/tab/index.ts';

export { default as TabList } from './components/tab-list/index.ts';
export type { TabListProps } from './components/tab-list/index.ts';

export { default as TabPanel } from './components/tab-panel/index.ts';
export type { TabPanelProps } from './components/tab-panel/index.ts';

export { default as Table } from './components/table/index.ts';
export type {
  SortDirection,
  TableColumnSizing,
  TableContext,
  TableDensity,
  TableHeaderSelectionContext,
  TableProps,
  TableSectionContext,
  TableSort,
  TableVerticalAlign,
} from './components/table/index.ts';

export { default as TableBody } from './components/table-body/index.ts';
export type { TableBodyProps } from './components/table-body/index.ts';

export { default as TableCell } from './components/table-cell/index.ts';
export type { TableCellProps } from './components/table-cell/index.ts';

export { default as TagInput } from '@lostgradient/tag-input/components/tag-input/index.ts';
export type { TagInputProps } from '@lostgradient/tag-input/components/tag-input/index.ts';

export { default as TableHeader } from './components/table-header/index.ts';
export type { TableHeaderProps } from './components/table-header/index.ts';

export { default as TableHeaderCell } from './components/table-header-cell/index.ts';
export type { TableHeaderCellProps } from './components/table-header-cell/index.ts';

export { default as TableRow } from './components/table-row/index.ts';
export type { TableRowProps, TableRowSelectionProps } from './components/table-row/index.ts';

export { default as TableOfContents } from '@lostgradient/table-of-contents/components/table-of-contents/index.ts';
export type {
  TableOfContentsItem,
  TableOfContentsProps,
} from '@lostgradient/table-of-contents/components/table-of-contents/index.ts';

export { default as Tabs } from './components/tabs/index.ts';
export type { TabsContext, TabsOrientation, TabsProps } from './components/tabs/index.ts';

export { default as Text } from './components/text/index.ts';
export type { TextElement, TextProps, TextVariant } from './components/text/index.ts';

export { default as Textarea } from '@lostgradient/textarea/components/textarea/index.ts';
export type {
  TextareaProps,
  TextareaVariant,
} from '@lostgradient/textarea/components/textarea/index.ts';

export { default as TimeField } from './components/time-field/index.ts';
export type {
  TimeFieldChange,
  TimeFieldGranularity,
  TimeFieldProps,
} from './components/time-field/index.ts';

export { default as ToastRegion } from '@lostgradient/toast-region/components/toast-region/index.ts';
export type {
  ToastApi,
  ToastItem,
  ToastOptions,
  ToastPosition,
  ToastRegionProps,
  ToastVariant,
} from '@lostgradient/toast-region/components/toast-region/index.ts';

export { default as TransferList } from '@lostgradient/transfer-list/components/transfer-list/index.ts';
export type {
  TransferListItem,
  TransferListProps,
  TransferListSchemaProps,
} from '@lostgradient/transfer-list/components/transfer-list/index.ts';

export { default as Timeline } from './components/timeline/index.ts';
export type {
  TimelineEntry,
  TimelineEntryKind,
  TimelineGroupBy,
  TimelineHeadingLevel,
  TimelineOrientation,
  TimelineProps,
  TimelineTone,
  TimelineVariant,
  TimelineWeekStartsOn,
} from './components/timeline/index.ts';

export { default as ThemeSwitch } from '@lostgradient/theme-switch/components/theme-switch/index.ts';
export type {
  ThemeSwitchProps,
  ThemeSwitchValue,
} from '@lostgradient/theme-switch/components/theme-switch/index.ts';

export { default as Toggle } from '@lostgradient/toggle/components/toggle/index.ts';
export type { ToggleProps } from '@lostgradient/toggle/components/toggle/index.ts';

export { default as ToolCallPanel } from './components/tool-call-panel/index.ts';
export type {
  ToolCallPanelError,
  ToolCallPanelLabels,
  ToolCallPanelPlacement,
  ToolCallPanelProps,
  ToolCallPanelResolving,
  ToolCallPanelStatus,
  ToolCallPanelView,
} from './components/tool-call-panel/index.ts';

export { default as ToolCallRail } from './components/tool-call-rail/index.ts';
export type {
  ToolCallRailCall,
  ToolCallRailLabels,
  ToolCallRailProps,
  ToolCallRailStatus,
} from './components/tool-call-rail/index.ts';

export { default as ToolPicker } from './components/tool-picker/index.ts';
export type {
  ToolPickerGroup,
  ToolPickerItem,
  ToolPickerProps,
} from './components/tool-picker/index.ts';

export {
  default as Toolbar,
  ToolbarGroup,
  ToolbarSpacer,
} from '@lostgradient/toolbar/components/toolbar/index.ts';
export type {
  ToolbarGroupProps,
  ToolbarOrientation,
  ToolbarProps,
  ToolbarSpacerProps,
} from '@lostgradient/toolbar/components/toolbar/index.ts';

export { default as Tree } from '@lostgradient/tree/components/tree/index.ts';
export type {
  FlattenedTreeDataItem,
  TreeDataItem,
  TreeExpandAllProps,
  TreeFilterPredicate,
  TreeProps,
  TreeRef,
  TreeReorderTarget,
  TreeSelectAllProps,
  TreeSelectionBehavior,
  TreeSelectionMode,
  TreeVirtualizedItemRenderState,
} from '@lostgradient/tree/components/tree/index.ts';

export { default as TreeItem } from '@lostgradient/tree/components/tree-item/index.ts';
export type {
  TreeItemProps,
  TreeItemRowContext,
  TreeItemSelectionState,
} from '@lostgradient/tree/components/tree-item/index.ts';

export { default as Tooltip } from './components/tooltip/index.ts';
export type { TooltipPlacement, TooltipProps } from './components/tooltip/index.ts';

export {
  default as VirtualList,
  getFixedVirtualWindow,
  parsePixelLength,
  resolveVirtualItemHeight,
  resolveVirtualOverscan,
} from '@lostgradient/virtual-list/components/virtual-list/index.ts';
export type {
  FixedVirtualWindow,
  FixedVirtualWindowItem,
  VirtualListProps,
  VirtualListRef,
  VirtualListRowContext,
  VirtualListScrollAlign,
  VirtualListScrollToIndexOptions,
} from '@lostgradient/virtual-list/components/virtual-list/index.ts';

export { default as VideoPlayer } from './components/video-player/index.ts';
export type {
  VideoPlayerActionsContext,
  VideoPlayerChapter,
  VideoPlayerMarker,
  VideoPlayerProps,
} from './components/video-player/index.ts';

export { default as VideoThumbnail } from './components/video-thumbnail/index.ts';
export type { VideoThumbnailProps } from './components/video-thumbnail/index.ts';

export { default as VisuallyHidden } from '@lostgradient/visually-hidden/components/visually-hidden/index.ts';
export type {
  VisuallyHiddenElement,
  VisuallyHiddenProps,
} from '@lostgradient/visually-hidden/components/visually-hidden/index.ts';

export { default as Waveform } from './components/waveform/index.ts';
export type {
  ChartDataTableVisibility as WaveformDataTableVisibility,
  WaveformProps,
  WaveformRenderMode,
  WaveformSchemaProps,
} from './components/waveform/index.ts';

export { default as Citation, resolveCitationLink } from './components/citation/index.ts';
export type {
  CitationLabels,
  CitationLink,
  CitationProps,
  CitationSource,
} from './components/citation/index.ts';

export { default as CodeLocation } from '@lostgradient/code-location/components/code-location/index.ts';
export type { CodeLocationProps } from '@lostgradient/code-location/components/code-location/index.ts';

export { default as DonutChart } from './components/donut-chart/index.ts';
export type { DonutChartDatum, DonutChartProps } from './components/donut-chart/index.ts';

export { default as FindBar } from './components/find-bar/index.ts';
export type { FindBarProps } from './components/find-bar/index.ts';

export { default as GuidanceRegion, useGuidance } from './components/guidance-region/index.ts';
export type {
  GuidanceApi,
  GuidanceClaim,
  GuidanceRegionProps,
  GuidanceStorage,
} from './components/guidance-region/index.ts';

export { default as Hero } from './components/hero/index.ts';
export type {
  HeroHeadingLevel,
  HeroLayout,
  HeroMediaFrame,
  HeroMediaPlacement,
  HeroProps,
  HeroTone,
} from './components/hero/index.ts';

export { default as InlineConfirm } from './components/inline-confirm/index.ts';
export type { InlineConfirmProps } from './components/inline-confirm/index.ts';

export { default as KeyValueEditor } from './components/key-value-editor/index.ts';
export type { KeyValueEditorProps, KeyValueEntry } from './components/key-value-editor/index.ts';

export { default as ModalRegion, useModal } from './components/modal-region/index.ts';
export type {
  ModalApi,
  ModalContentControls,
  ModalRegionProps,
  OpenModalOptions,
} from './components/modal-region/index.ts';

export { default as QuotaMeter } from './components/quota-meter/index.ts';
export type { QuotaMeterProps } from './components/quota-meter/index.ts';

export { default as RadarChart } from './components/radar-chart/index.ts';
export type {
  RadarChartAxis,
  RadarChartProps,
  RadarChartSchemaProps,
  RadarChartSchemaSeries,
  RadarChartSeries,
} from './components/radar-chart/index.ts';

export { default as RelativeTime } from '@lostgradient/relative-time/components/relative-time/index.ts';
export type { RelativeTimeProps } from '@lostgradient/relative-time/components/relative-time/index.ts';

export { default as TerminalFrame } from './components/terminal-frame/index.ts';
export type {
  TerminalFrameDimensions,
  TerminalFrameProps,
  TerminalFrameStatus,
} from './components/terminal-frame/index.ts';

export {
  default as TerminalOutput,
  parseTerminalOutput,
} from '@lostgradient/terminal-output/components/terminal-output/index.ts';
export type {
  TerminalForeground,
  TerminalLine,
  TerminalOutputProps,
  TerminalTextRun,
} from '@lostgradient/terminal-output/components/terminal-output/index.ts';

export { default as Testimonial } from './components/testimonial/index.ts';
export type {
  TestimonialAlign,
  TestimonialAuthor,
  TestimonialProps,
  TestimonialSize,
  TestimonialSurface,
} from './components/testimonial/index.ts';

export { default as ZoomPanViewer } from './components/zoom-pan-viewer/index.ts';
export type { ZoomPanViewerProps } from './components/zoom-pan-viewer/index.ts';

export { default as MarkdownField } from './components/markdown-field/index.ts';
export type { MarkdownFieldMode, MarkdownFieldProps } from './components/markdown-field/index.ts';
// </generated:component-exports>

// Hand-authored root exports: everything that is not a component barrel.
export type { FormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
export { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';
export {
  formatCompactAge,
  formatDate,
  formatDateTime,
  formatDayAndTime,
  formatDayHeading,
  formatRelativeTime,
  formatScheduleTime,
  formatTimeOfDay,
  formatTimeZoneLabel,
  formatTimestamp,
  keepMeridiemAttached,
} from '@lostgradient/foundation/utilities/format-date.ts';
export type {
  DateFormatOptions,
  DateInput,
  DayHeadingOptions,
  RelativeTimeFormatOptions,
  TimeZoneLabelOptions,
} from '@lostgradient/foundation/utilities/format-date.ts';
export { formatDuration } from '@lostgradient/foundation/utilities/format-duration.ts';
export {
  INPUT_MODALITY_ATTRIBUTE,
  trackInputModality,
} from '@lostgradient/foundation/utilities/input-modality.ts';
export type {
  SortableAnnouncements,
  SortableItemContext,
  SortableReorderChange,
} from '@lostgradient/foundation/utilities/sortable-controller.types.ts';
export {
  THEME_CHANGING_ATTRIBUTE,
  guardThemeTransitions,
} from '@lostgradient/tokens/theme-transition-guard';
export type { ThemeTransitionGuardOptions } from '@lostgradient/tokens/theme-transition-guard';
export { setCodeHighlighterContext } from './_internal/code-highlighter-context.ts';
export type {
  AreaChartMode,
  BarChartDatum,
  BarChartMode,
  BarChartOrientation,
  BarChartPlacedBar,
  BarChartSchemaDatum,
  BarChartSchemaSeries,
  BarChartSeries,
  ChartAxisConfiguration,
  ChartAxisSchemaConfiguration,
  ChartCartesianSchemaSeries,
  ChartCartesianSeries,
  ChartDataTableVisibility,
  ChartFormatterContext,
  ChartGeometry,
  ChartJsonValue,
  ChartJsonXValue,
  ChartLegendPosition,
  ChartMarkContext,
  ChartNumericValue,
  ChartPoint,
  ChartSchemaPoint,
  ChartSharedProps,
  ChartTarget,
  ChartTheme,
  ChartTickFormatter,
  ChartValueFormatter,
  ChartXAxisConfiguration,
  ChartXValue,
  NormalizedXValue,
  PlacedPoint,
} from './components/chart.types.ts';
export * from './exports/icons.ts';
export * from './exports/utilities.ts';
export * from './highlighters/shiki/index.ts';
// The full-registry adapter keeps its own module so that only a consumer that
// imports `fullShikiHighlighter` bundles Shiki's complete grammar and theme
// registries. Nothing else in cinder imports `default.ts`.
export {
  createBodyScrollLock,
  dockedToBottom,
  scrollEdgeFade,
} from '@lostgradient/foundation/utilities/attachments.ts';
export { default as tokenIndex } from '@lostgradient/tokens/index.json' with { type: 'json' };
export { default as motionDefaultTokens } from '@lostgradient/tokens/modes/motion-default' with { type: 'json' };
export { default as motionForcedReducedTokens } from '@lostgradient/tokens/modes/motion-forced-reduced' with { type: 'json' };
export { default as motionReducedTokens } from '@lostgradient/tokens/modes/motion-reduced' with { type: 'json' };
export {
  TOKEN_REGISTRY,
  type TokenRegistry,
  type TokenRegistryEntry,
} from '@lostgradient/tokens/registry';
export { default as resolvedDarkTokens } from '@lostgradient/tokens/resolved/dark' with { type: 'json' };
export { default as resolvedDarkReducedMotionTokens } from '@lostgradient/tokens/resolved/dark-reduced-motion' with { type: 'json' };
export { default as resolvedLightTokens } from '@lostgradient/tokens/resolved/light' with { type: 'json' };
export { default as resolvedLightReducedMotionTokens } from '@lostgradient/tokens/resolved/light-reduced-motion' with { type: 'json' };
export { default as tokenResolver } from '@lostgradient/tokens/resolver' with { type: 'json' };
export { default as colorTokens } from '@lostgradient/tokens/sets/colors' with { type: 'json' };
export { default as componentTokens } from '@lostgradient/tokens/sets/components' with { type: 'json' };
export { default as foundationTokens } from '@lostgradient/tokens/sets/foundation' with { type: 'json' };
export { default as semanticTokens } from '@lostgradient/tokens/sets/semantic' with { type: 'json' };
export { default as darkThemeTokens } from '@lostgradient/tokens/themes/dark' with { type: 'json' };
export { default as lightThemeTokens } from '@lostgradient/tokens/themes/light' with { type: 'json' };
export { shikiHighlighter as fullShikiHighlighter } from './highlighters/shiki/default.ts';
