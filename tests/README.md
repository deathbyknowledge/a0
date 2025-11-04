# Agent-0 Tests

This directory contains all tests for the Agent-0 runtime library.

## Structure

```
tests/
├── test-worker.ts         # Test Worker using createRuntime() API
├── unit/                  # Unit tests
│   ├── agent-mental.test.ts
│   ├── dsl.test.ts
│   ├── logic.test.ts
│   ├── stores.test.ts
│   └── utils.test.ts
└── integration/           # Integration tests
    └── runtime.integration.test.ts
```

## Test Worker

`test-worker.ts` creates a runtime instance using the public `createRuntime()` API with:
- Test capabilities (`respond`, `echo`)
- A default `assistant` agent for integration tests
- No LLM configuration (tests use MockOracle by default)

This ensures integration tests validate the actual user-facing API.

## Running Tests

```bash
# Run all tests (unit + integration)
npm run test

# Run only unit tests
npm run test:unit

# Run only integration tests
npm run test:e2e

# Watch mode
npm run test:watch
```

## Configuration

Tests use:
- `vitest.config.ts` - Points to `tests/**/*.test.ts` and uses `test-worker.ts`
- `wrangler.test.jsonc` - Cloudflare Workers configuration for the test worker
- Cloudflare Workers vitest pool for integration tests with Durable Objects

## Adding New Tests

### Unit Tests
Place in `tests/unit/` and name with `.test.ts` extension.

### Integration Tests
Place in `tests/integration/` and use the `SELF` helper from `cloudflare:test` to make HTTP requests to the test worker.

