# Armorer changelog

## 3.0.0

- Import `createManualRuntimeServices`, `createMockTool`, `createTestRegistry`, `createTestToolbox`, and `createToolboxRecorder` from `armorer/testing`. These helpers moved out of the root entry point.
- Use `armorer/mcp/http` to import the HTTP transport.
- The root entry point adds `approvalOnlyPolicy`, `hasSignedApprovalState`, `toolboxProjectionInterruption`, and `verifyToolboxPendingApproval`.
