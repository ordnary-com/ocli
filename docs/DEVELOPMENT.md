# Development

## Structure

| Path | Contents |
| --- | --- |
| `src/index.ts` | Entry point: the command tree, global flags and error handling. |
| `src/command.ts` | The `Command` and `Group` types and the help layout. |
| `src/args.ts` | The argument parser. Unknown flags are errors. |
| `src/api.ts` | The Cloud API client (`https://api.ordnary.com/v1`) and its error mapping. |
| `src/config.ts` | The saved token in `~/.config/ordnary/cli.json` and the environment overrides. |
| `src/ui.ts` | Output: banner, status lines, error boxes, tables, JSON, spinner. |
| `src/prompt.ts` | Confirmations, hidden input and standard input. |
| `src/commands/<product>.ts` | One `Group` per product. |
| `test/` | Unit tests (Vitest). |

## Setup

```sh
pnpm install
pnpm build        # bundles to dist/ocli.mjs
pnpm test
pnpm typecheck
node dist/ocli.mjs --help
```

To try it against a local console API, set `ORDNARY_API_URL=http://localhost:8090`.

## Output conventions

The output follows the conventions of wrangler and cf, so it feels familiar:

- The result goes to standard output: a table, a field list, or JSON with `--json`. Everything else goes to standard error.
- A finished step is `✓ Deployed blog`, a detail under it `→ https://...`, a warning `▲ [WARNING] ...`.
- Errors are boxed down the left edge with a hint under them, and exit with status `1`.
- Every destructive command asks first and refuses without a terminal unless `--yes` is given.
- Commands accept a resource by name or id.

## Adding a command

Add a `Command` to the product's `Group` in `src/commands/<product>.ts`. Declare its positionals in `args` and its options in `flags`; the help text is generated from them. Call the API through `api` from `src/api.ts`, print the result with `printTable`, `printFields` or `printJSON`, and status with `log`.

`ocli login` uses the browser login in console-api (`internal/clilogin`): `POST /v1/cli/login` starts it and returns a user code and a console link (`/cli-login?code=...`), the person approves it there, and `POST /v1/cli/login/token` hands the new API token over once. `GET /v1/token` (whoami) and `DELETE /v1/token` (logout) work with any valid token, whatever its scopes.

## Releasing

1. Bump `version` in `package.json` and commit.
2. Run `npm publish --auth-type=web` in a terminal and confirm in the browser. `prepublishOnly` runs the typecheck, tests and build first.
3. Copy `dist/ocli.mjs` to `console/apps/console-react/public/cli/ocli.mjs`, which the console serves as a single-file download.

## Releasing

1. Bump `version` in `package.json`, then `npm publish --auth-type=web` from a real terminal (it needs a passkey).
2. Update Homebrew: `node scripts/homebrew-formula.mjs > ../homebrew-tap/Formula/ocli.rb` in a clone of `ordnary-com/homebrew-tap`, then commit and push there.
3. Copy `dist/ocli.mjs` to `console/apps/console-react/public/cli/ocli.mjs`.

Runtime logs (`ocli runtimes tail`) come from `GET /v1/runtimes/{id}/logs?since=<ms>`, downloads from `GET /v1/object-storage/buckets/{bucket}/objects/{key}`; both are in console-api.
