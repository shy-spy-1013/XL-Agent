# Contributing to Xiaoling

Small, reproducible changes are easiest to review. Open an issue for a new capability or a change to permissions. Report vulnerabilities through [private disclosure](SECURITY.md#private-disclosure).

## Develop

Use Node.js 24.9+ and pnpm 11.25.0. Work from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm xiaoling
```

The command builds the client and starts a local engine. Keep its login URL private. Use a fresh data directory for manual experiments. To launch separately, run `pnpm xiaoling:build` followed by `node apps/xiaoling/src/main.ts --home ./data/demo --port 18792`.

## Code and tests

- Backend TypeScript runs directly in Node's strip-only mode. Use explicit `.ts` relative imports and `import type` for types. Avoid enums, namespaces, constructor parameter properties and syntax that needs transpilation.
- Keep policy checks at the service boundary. A new tool should define its read scope, possible writes, approval behavior, failure path and log redaction.
- Use temporary homes, disposable databases and synthetic credentials in tests. Cover both allowed and rejected actions. Avoid paid calls and live accounts in CI.
- Update both READMEs when a user-facing command or setup step changes. Regenerate the lockfile with the pinned pnpm version when dependencies change.

```sh
pnpm typecheck
pnpm xiaoling:build
pnpm test
pnpm eval:memory -- --suite all --dry-run
```

## Submit a pull request

Branch from `main`. Describe the user-visible change, how to reproduce the problem, what you tested and any remaining risk. Include redacted screenshots for visual changes. For permission changes, explain the trust boundary and include a negative test. Keep generated output, personal settings, credentials and evaluation artifacts out of the diff.
