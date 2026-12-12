# ocli

`ocli` is the Ordnary Cloud CLI. Use it from a terminal or from CI to manage
Sites, Runtimes, Serverlite, Object Storage, Halyard, Interconnect and Netway.
It talks to the Cloud API (`https://api.ordnary.com/v1`) with an account API
token.

```sh
npm i -g @ordnary/ocli
ocli login                 # paste a token from Account > API tokens
ocli sites deploy ./dist --site blog
```

Without installing: `npx @ordnary/ocli sites list`. A single-file copy is
also served at https://console.cloud.ordnary.com/cli/ocli.mjs.

It needs Node 20 or later and has no runtime dependencies. In CI, set
`ORDNARY_API_TOKEN` instead of running `ocli login`. To point it at another
API, set `ORDNARY_API_URL`. When installed as a package, `ordnary` also works
as a second name for the command.

## Output

The output follows the conventions of wrangler and cf:

- Results go to stdout, as tables or as JSON with `--json`. Status lines,
  warnings, errors and the banner go to stderr, so `ocli sites list --json | jq`
  works.
- Finished steps print as `✓ Deployed blog`, details as `→ https://...` and
  warnings as `▲ [WARNING]`. Errors appear in a box down the left edge, with a
  hint under them.
- `NO_COLOR` and `FORCE_COLOR` are honoured. Colour is only used when writing to
  a terminal.
- Destructive commands ask before they run. Without a terminal they refuse
  unless you pass `--yes`.
- `--dry-run` prints the requests that would change something, and sends none.

## Develop

```sh
pnpm install
pnpm build        # dist/ocli.mjs
pnpm test
```

Each product's commands live in `src/commands/<product>.ts` as one `Group`.

`ocli login` and `ocli whoami` check the token with `GET /v1/token`. Any valid
token may call it, whatever its scopes. The endpoint lives in console-api.

To serve a new build, copy `dist/ocli.mjs` to
`console/apps/console-react/public/cli/ocli.mjs` and deploy the console.
