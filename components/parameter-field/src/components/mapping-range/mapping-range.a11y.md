# MappingRange design and accessibility review

## Design review (required)

- Reviewer: Cinder implementation and rendered fixture review for COR-3329.
- Review outcome: Direct tests cover the component contract. The hosted desktop, tablet and mobile fixtures cover light and dark themes.
- Nearest neighbours: Input, Slider and ParameterField.
- Why this component exists: Slider in range mode uses lower and upper bounds. A source mapping keeps the identity of each endpoint when values are reversed or equal.
- Findings and resolutions: non-finite and out-of-range endpoints do not produce misleading curve geometry; endpoint edits retain source order.

## Novel interaction accessibility review

- Applies: no. The component composes native labelled Cinder number inputs and a fieldset, with no novel keyboard or focus model.

### Focus management

The browser retains input focus during edits. No implicit apply action or focus movement is introduced.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Endpoint inputs | Move through controls in source order using native input behavior. |

### Assistive-technology announcements

Each numeric input has its visible associated label. Disabled fieldsets and inputs expose native disabled state. Invalid input is not committed to the consumer. The rendered review covers narrow widths. Screen-reader combinations, zoom and contrast measurements remain unverified.
