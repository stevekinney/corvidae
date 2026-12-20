# RoutingDiagram design and accessibility review

## Design review (required)

- Reviewer: Cinder implementation review for COR-3329.
- Review outcome: The component uses ordinary buttons for interactive stages and removes tab stops from read-only routes.
- Nearest neighbours: Breadcrumbs and Button.
- Why this component exists: Serial and parallel routes connect named endpoints. Unlike a navigation trail, a route can also connect them directly.
- Findings and resolutions: Repeated stage names include their visible markers in the accessible name. Input and output names wrap and the route has a textual equivalent.

## Novel interaction accessibility review

- Applies: no. The diagram uses native button activation with no custom navigation mode.

### Focus management

Tab visits interactive nodes in source order. The consumer controls where focus goes after selection. A read-only diagram adds no focus stops.

### Keyboard matrix

| Key or gesture    | Context           | Expected behavior                           |
| ----------------- | ----------------- | ------------------------------------------- |
| Tab and Shift+Tab | Interactive route | Visit each stage in document order.         |
| Enter or Space    | Stage button      | Report the stage and path identifiers once. |

### Assistive-technology announcements

Each named group includes a list of input, stages and output. Parallel paths identify their arrangement in the list name. Component tests check the exposed names and list text. No screen reader session was recorded.
