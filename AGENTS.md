# ocli: the Ordnary Cloud CLI

`ocli` is the command line for Ordnary Cloud: Sites, Runtimes, Serverlite, Object Storage, Halyard, Interconnect and Netway. When a task involves Ordnary Cloud resources, use `ocli` rather than calling the API by hand.

**Prefer the CLI's own help over memory.** Run `ocli <command> --help` before using a command you have not used in this session. Help lists every option and shows examples.

## Run it

```sh
ocli --version                 # installed globally (npm i -g @ordnary/ocli)
npx @ordnary/ocli --version    # or without installing
```

It needs Node.js 20 or later.

## Sign in first

```sh
ocli whoami        # which token, account and product access are in use
```

If `whoami` fails with "not logged in", pick one of these:

- **A person is present.** Run `ocli login --no-browser`. It prints a code and a link. Give both to the person: they open the link, check the code and choose Allow access. The command waits up to ten minutes, then saves the token. You cannot approve the login yourself.
- **Unattended (CI, scripts, agents without a person).** Set `ORDNARY_API_TOKEN` to an API token from the console (Account > API tokens). Never ask for a token in chat, and never print it.

With several accounts signed in, `ocli profiles` lists them and `--profile <name>` picks one for a command. Do not run `ocli switch` unless asked: it changes the account for the person's later commands too.

A token only reaches the products and access (read, or read and write) it was given. A `403` with `forbidden` means the token lacks that product or write access. Report this to the person; do not try another token.

## Read the output

| What | How |
| --- | --- |
| Results | Standard output. Add `--json` for machine-readable output, and parse that, not the tables. |
| Status, warnings, errors | Standard error. Never parse them. |
| Success | Exit status `0`. |
| Failure | Exit status `1`, with an error box on standard error that states the problem and usually a hint. |
| Quiet | `--quiet` leaves out status lines. `ORDNARY_HIDE_BANNER=1` leaves out the banner. |

Commands take a resource by **name or id**, for example `ocli sites info blog`.

## Work safely

- **Preview changes.** `--dry-run` prints the requests that would change something, as JSON, and sends none. Reads still run.
- **Deletions need confirmation.** Without a terminal, which is how agents run, every delete or remove refuses with exit status `1` unless `--yes` is passed. Only pass `--yes` when the person has asked for that exact deletion. Deleted sites, databases, buckets and networks cannot be restored.
- **Keep secrets out of arguments.** Pipe them in on standard input, so they stay out of shell history and logs:
  `printf %s "$VALUE" | ocli runtimes secret put <runtime> <NAME>`
- **WireGuard private keys.** `ocli interconnect tunnels create` without `--public-key` prints a new private key once; Ordnary never has it. Pass `-o <file>` so it goes into a file only the person can read (mode 0600) instead of your output, and do not repeat the key in chat.
- **Costs.** Creating resources can start billing. If a command fails with `402` and `product_not_activated` or `deposit_required`, the product must be activated in the console (https://console.cloud.ordnary.com). Tell the person; you cannot do this with `ocli`.

## Projects

A folder with `ordnary.toml` deploys with `ocli deploy`: it runs the `build` commands in the file, creates the site or runtime if needed, and deploys. Read `ordnary.toml` first to see what it deploys to. `ocli init` creates one (in an existing JS project it writes only `ordnary.toml`). Deploying is a production change: use `ocli deploy --preview` unless the person asked to go live.

## Commands

| Command | What it does |
| --- | --- |
| `ocli init [dir] [--template static\|runtime]` | Start a project, or add `ordnary.toml` to an existing one. |
| `ocli deploy [--preview] [--no-build] [-m <text>]` | Build and deploy the project in this folder. |
| `ocli login [--no-browser]` | Sign in through the browser (a person approves). |
| `ocli login --token-stdin` | Save an existing API token, read from standard input. |
| `ocli whoami` | Show the token, account and access in use. |
| `ocli logout` | Revoke the saved token and remove it from this machine. |
| `ocli profiles` / `switch <profile>` | List signed-in accounts, or change the current one. |
| `ocli sites list` | List sites. |
| `ocli sites create <name> [--spa]` | Create a site on `<name>.site.ordnary.com`. |
| `ocli sites info <site>` | Show a site. |
| `ocli sites deploy <dir> --site <site> [--branch <b>] [--preview] [-m <text>]` | Upload a built folder. Only changed files are sent. It needs an `index.html` at the top. |
| `ocli sites deployments <site>` | List deployments. |
| `ocli sites promote <site> <deployment>` | Make an earlier or preview deployment live (a rollback). An id prefix is enough. |
| `ocli sites build <site> [--branch <b>] [--no-wait]` | Build from the connected repository and follow the log. |
| `ocli sites domains list\|add\|remove <site> [hostname]` | Manage custom domains. `add` prints the DNS records to create. |
| `ocli sites delete <site>` | Delete a site. |
| `ocli runtimes list` / `templates` | List runtimes, or the templates to start from. |
| `ocli runtimes create <name> (--script <file> \| --template <id>) [--var K=V]` | Create a runtime on `<name>-<label>.runtime.ordnary.com` (the label is fixed per account). |
| `ocli runtimes deploy <runtime> [--script <file>] [--var K=V] [--compatibility-date D]` | Deploy a new script, variables or settings. `--var` replaces all variables. |
| `ocli runtimes info <runtime> [--source]` | Show a runtime, or print its deployed script. |
| `ocli runtimes metrics <runtime> [--hours 24\|168\|720]` | Show requests, errors and CPU time. |
| `ocli runtimes tail <runtime> [--status error] [--search text] [--once]` | Follow logs. It runs until stopped; agents should pass `--once`, which prints the last minute and exits. |
| `ocli runtimes secret list\|put\|delete <runtime> [name]` | Manage secrets. `put` reads the value from standard input. |
| `ocli runtimes domains list\|add\|remove <runtime> [hostname]` | Manage custom domains. `add` prints the DNS record to create. |
| `ocli runtimes delete <runtime>` | Delete a runtime. |
| `ocli serverlite list` / `create <name>` / `info <db>` / `tables <db> [--schema]` | Manage SQLite databases. |
| `ocli serverlite query <db> "<sql>" [-p value]...` | Run SQL with bound `?` parameters. `--file f.sql` or standard input also work. |
| `ocli serverlite shell <db>` | Interactive SQL prompt, for people. Agents use `query`. |
| `ocli serverlite delete <db>` | Delete a database and all its data. |
| `ocli storage list [bucket[/prefix]] [-r]` | List buckets, or the objects in one. |
| `ocli storage create <bucket>` | Create a bucket. |
| `ocli storage put <file> <bucket>[/key or /folder/]` | Upload a file. Large files go in parts automatically. |
| `ocli storage get <bucket/key> [dest\|-]` | Download an object to a file, or to standard output with `-`. |
| `ocli storage sync <src> <dst> [--delete]` | Copy new and changed files: local folder first uploads, bucket first downloads. `--delete` removes what the source lacks; check with `--dry-run` first. |
| `ocli storage rm <bucket/key>` / `delete-bucket <bucket>` | Delete an object, or an empty bucket. |
| `ocli halyard projects` / `create-project <name>` | List or create flag projects. |
| `ocli halyard list <project>` | Show flags and where each is on. |
| `ocli halyard create <project> <key> [--kind string --variation a --variation b]` | Create a flag. It starts off everywhere. |
| `ocli halyard on\|off <project> <key> [--env production]` | Turn a flag on or off in one environment. |
| `ocli halyard info\|delete <project> <key>` | Show or delete a flag. |
| `ocli interconnect list` / `create <name>` / `machines <network>` / `delete <network>` | Manage private networks. |
| `ocli interconnect keys list\|create <network> [--reusable] [--expires-in hours]` | Manage enrollment keys. `create` prints the key once, on standard output. |
| `ocli interconnect tunnels list` / `pops` | List IPv6 tunnels, or the locations (PoPs) a tunnel can be created at. |
| `ocli interconnect tunnels create --pop <code> [--name <text>] [--public-key <key>] [-o <file>]` | Create an IPv6 tunnel: a routed /64 over WireGuard. Without `--public-key` it generates the key pair on this machine and prints the private key once, in the wg-quick config. |
| `ocli interconnect tunnels config <tunnel> [-o <file>]` | Print a tunnel's wg-quick config, with a placeholder for the private key. |
| `ocli interconnect tunnels rename <tunnel> <name>` / `delete <tunnel>` | Rename or delete a tunnel. |
| `ocli netway list` / `info <app>` / `delete <app>` | Manage applications behind Netway. `info` shows DNS and certificate status. |
| `ocli netway create <hostname> --origin <host> [--api] [--profile standard\|strict\|api]` | Put a website or API behind Netway. It prints the DNS records to create. |
| `ocli status` | Whether Ordnary Cloud is up, with incidents. Check it when requests fail unexpectedly. |
| `ocli ping` | Latency to the API and the nearest edge location. |
| `ocli open [kind] [name]` | Open a console page in the browser; without a terminal it prints the URL. |
| `ocli mcp` | Serve the commands as MCP tools (see below). |

`ocli` cannot change billing or manage account members. Those are done in the console.

## As an MCP server

`ocli mcp` offers the commands above as tools over the Model Context Protocol (`claude mcp add ordnary -- ocli mcp`). Tool names are the command path joined by underscores, such as `sites_deploy`. Results are the `--json` output. Deletions need `confirm: true`; set it only when the person asked for that exact deletion. Signing in is not a tool: ask the person to run `ocli login`.

## Recipes

```sh
# Build, deploy, and check the result
npm run build && ocli sites deploy ./dist --site blog --json | jq -r .url

# Deploy a branch as a preview, then promote it once it is approved
ocli sites deploy ./dist --site blog --branch feature-x
ocli sites promote blog <deployment-id>

# Inspect a database before changing it
ocli serverlite tables app --schema
ocli serverlite query app "select count(*) as n from users" --json

# Change runtime code and check that it is healthy
ocli runtimes deploy api --script dist/worker.js
ocli runtimes tail api --once --status error --json
ocli runtimes metrics api --json

# Deploy the project in this folder as a preview, and get its URL
ocli deploy --preview --json | jq -r .site.url

# Back up a bucket folder
ocli storage sync backups/2026 ./backup
```

## Working on this repository

This section is for changing `ocli` itself, not for using it.

- How it is built: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Run `pnpm typecheck`, `pnpm test` and `pnpm build` before committing.
- Commit straight to `main`, with Conventional Commits (`feat: ...`, `fix: ...`, `docs: ...`).
- Keep the output split: results on standard output, everything else on standard error.
- Product copy never names the infrastructure providers behind Ordnary Cloud.
- This file is the source of `skills/ocli/SKILL.md`, which `pnpm build` regenerates from everything above this section. When you add or change a command, update the Commands table here.
