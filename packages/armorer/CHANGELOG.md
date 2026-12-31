# Armorer changelog

## Unreleased

- A tool that throws an error with the code `STORAGE_UNAVAILABLE` now returns a `transient`, retryable error. Storage adapters use the code for a connection that was lost or refused.

## 3.1.0

- Import `registerWebMCPTools` from `armorer/webmcp` to expose selected toolbox operations on a browser page. The toolbox validates the original arguments once. Abort the registration signal or call the disposer to remove just those tools.
- Use `toolbox.toOpenAIResponsesTools()` to format tools for the OpenAI Responses API.

## 3.0.0

- Import `createManualRuntimeServices`, `createMockTool`, `createTestRegistry`, `createTestToolbox`, and `createToolboxRecorder` from `armorer/testing`. These helpers moved out of the root entry point.
- Use `armorer/mcp/http` to import the HTTP transport.
- The root entry point adds `approvalOnlyPolicy`, `hasSignedApprovalState`, `toolboxProjectionInterruption`, and `verifyToolboxPendingApproval`.
