# Historical test plan

This file summarizes the original test strategy. Current commands and observed results are maintained in [PROGRESS.md](../PROGRESS.md).

## Test levels

- Vitest unit and integration tests for NOVA parsing, indexes, server routes, authentication, workflows, and browser state.
- Supertest HTTP coverage for API keys, authentication, NOVA, workflows, and route boundaries.
- Playwright coverage for setup, editors, graphs, identity, intelligence, workflows, and visual snapshots.
- TypeScript typecheck and production build.
- Docker build/start and Compose validation when Docker is available.

## Evidence rule

A test or build is reported as passed only when it was executed successfully. Environment failures,
portability issues, visual differences, and unresolved locks must be documented instead of hidden
or normalized with disabled assertions.
