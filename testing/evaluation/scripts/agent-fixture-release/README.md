# Corvidae agent fixtures

The package provides deterministic scenario inputs, expected observations, a scripted model and a scripted Armorer tool. The base fixtures run offline on Bun and Node.js. Each execution engine reports only the scenarios it separately qualifies.

Import the representative inputs and `matchesAgentScenario` from `@lostgradient/agent-fixtures/scenarios`. Import `createScriptedGenerate` from `@lostgradient/agent-fixtures/scripted-generate` or `createScriptedTool` from `@lostgradient/agent-fixtures/scripted-tool`. Named barriers let a test observe and release a blocked call. Scripted failures let a test cover recovery and uncertain outcomes without calling a provider.

Optional live model quality evaluations use the separate evaluation workflow. They require their own provider configuration, trial policy, and spend budget.
