# Selling a feature with billing

The application that the billing README builds in [A whole application](../../../packages/billing/README.md#a-whole-application), kept here so that it can be tested. [Running and deploying it](../../../packages/billing/README.md#running-and-deploying-it) says how to install, run and deploy it.

In this workspace, `bun run --filter '@lostgradient/workerd-testing' test:billing-consumer --packed` installs a copy outside the repository and drives it in workerd. Change a file here and the guide together; `testing/workerd/src/billing-guide.integration.test.ts` fails when they differ.
