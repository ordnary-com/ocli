<img src="https://raw.githubusercontent.com/ordnary-com/.github/main/profile/ordnary-mark.png" alt="Ordnary Cloud" width="72">

<a href="https://www.npmjs.com/package/@ordnary/ocli"><img src="https://img.shields.io/npm/v/@ordnary/ocli?logo=npm&logoColor=white&color=CB3837" alt="npm version"></a>
<a href="https://discord.ordnary.com"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
<a href="https://github.com/ordnary-com/ocli"><img src="https://img.shields.io/badge/GitHub-ordnary--com%2Focli-181717?logo=github&logoColor=white" alt="GitHub"></a>

`ocli` is the command line for Ordnary Cloud. With it you deploy sites and runtimes, query databases, upload files, turn feature flags on and off, and manage private networks and protected websites, all from your terminal or a CI pipeline.

`ocli` signs in through your browser and works with an API token on your Ordnary Cloud account. Everything it does goes through the same API as the [console](https://console.cloud.ordnary.com), so it is subject to the same permissions, limits and billing.

## Install

```sh
npm install --global @ordnary/ocli
# or
brew install ordnary-com/tap/ocli
```

`ocli` needs Node.js 20 or later and has no other dependencies. Once a day it checks npm for a newer version and mentions it in the banner. You can also run it without installing:

```sh
npx @ordnary/ocli sites list
```

## Quick start

```sh
ocli login                  # approve in the browser
ocli init blog              # a small site with an ordnary.toml
cd blog && ocli deploy      # live at https://blog.site.ordnary.com
```

In an existing project (Vite, Astro, Next.js, Angular and others), run `ocli init` in its folder: it writes only `ordnary.toml`, with the build command and output folder it detects.

## Projects

`ordnary.toml` says what a folder deploys to, so `ocli deploy` needs no flags. It runs the build, creates the site or runtime on the first deploy, and uses the last git commit as the deployment message.

```toml
[site]
name = "blog"               # blog.site.ordnary.com
dir = "dist"                # the folder to upload
build = "npm run build"     # optional, runs before each deploy
spa = true                  # optional, serve index.html for unknown paths

[runtime]                   # a project can have a site, a runtime, or both
name = "api"
script = "dist/worker.js"

[runtime.vars]
MODE = "production"
```

`ocli deploy --preview` deploys the site as a preview with its own URL, and shows a QR code to open it on your phone. `--no-build` skips the build.

## Signing in

`ocli login` opens the console in your browser and shows a code. Check that the browser shows the same code, then choose **Allow access**. That creates an API token for this machine, with read and write access to every product, valid for 90 days. The browser can be on another device: with `--no-browser`, `ocli` only prints the link, which suits SSH sessions and containers.

| Command | Description |
| --- | --- |
| `ocli login` | Sign in through the browser. |
| `ocli login --token-stdin` | Save an API token you created yourself, for example with fewer permissions. |
| `ocli whoami` | Show the token, account and access in use. |
| `ocli logout` | Revoke the token and remove it from this machine. |

Approving needs the owner or an admin role in the account. Every token, including those made by `ocli login`, is listed under **Account > API tokens** in the console, where you can revoke it.

## Overview

| Command | Description |
| --- | --- |
| `ocli sites` | Static sites on `<name>.site.ordnary.com`: deploy folders, previews per branch, Git builds, rollbacks and custom domains. |
| `ocli runtimes` | Serverless JavaScript on `<name>-<label>.runtime.ordnary.com`: deploy scripts, variables and secrets, follow logs with `tail`, and see metrics. |
| `ocli serverlite` | Serverless SQLite databases: run SQL from an argument, a file or standard input, list tables, or open an interactive `shell`. |
| `ocli storage` | Ordnary Object Storage: create buckets, upload, download and delete files, and `sync` folders both ways. Large files go in parts. |
| `ocli halyard` | Feature flags: create projects and flags, and turn flags on or off per environment. |
| `ocli interconnect` | Private networks between your machines: networks, their machines and enrollment keys. |
| `ocli tunnels` | IPv6 tunnels: a routed /64 of public IPv6 over WireGuard, with a ready wg-quick config. |
| `ocli netway` | Put your own websites and APIs behind Netway, with the DNS records to add. |
| `ocli init`, `deploy` | Start a project, and build and deploy it from `ordnary.toml`. |
| `ocli login`, `logout`, `whoami` | Sign in through the browser, sign out, and show the token in use. |
| `ocli profiles`, `switch` | Work with more than one account. |
| `ocli status`, `ping` | See whether Ordnary Cloud is up, and the latency from where you are. |
| `ocli open` | Open the console, or a resource in it, in your browser. |
| `ocli completion` | Tab completion for zsh, bash and fish, including the names of your resources. |
| `ocli mcp` | Run as an MCP server, so AI agents get `ocli`'s commands as tools. |

Run `ocli <command> --help` for the subcommands and options of each, with examples.

## Examples

```sh
# Deploy a preview of a branch, with its own URL
ocli sites deploy ./dist --site blog --branch feature-x -m "New header"

# Roll back to an earlier deployment
ocli sites deployments blog
ocli sites promote blog d0a1b2c3

# Deploy a runtime and set a secret from a password manager
ocli runtimes deploy api --script dist/worker.js --var MODE=production
op read op://vault/stripe | ocli runtimes secret put api STRIPE_KEY

# Run SQL with bound parameters, or a whole file
ocli serverlite query app "select * from users where email = ?" -p ada@example.com
ocli serverlite query app --file schema.sql

# Follow a runtime's logs, only the errors
ocli runtimes tail api --status error

# Mirror a folder to a bucket, removing what is gone locally
ocli storage sync ./public assets/site --delete

# Explore a database interactively
ocli serverlite shell app

# Upload a file into a folder of a bucket
ocli storage put logo.png assets/img/

# Turn a feature flag on in staging
ocli halyard on web new-checkout --env staging

# Get a routed IPv6 /64 in Frankfurt; the key pair is made locally
ocli tunnels create --pop fra -o ordnary6.conf
sudo wg-quick up ./ordnary6.conf
```

## Scripting and CI

`ocli` is built to be used from scripts as well as by hand:

| Behaviour | Description |
| --- | --- |
| `--json` | Prints the result as JSON on standard output, for `jq` and other tools. |
| Standard output | Carries only the result. Progress, warnings, errors and the banner go to standard error. |
| Exit status | `0` on success, `1` on any error, so a failed deploy fails the pipeline. |
| `--yes` | Confirms deletions. Without a terminal, `ocli` refuses to delete anything unless `--yes` is given. |
| `--dry-run` | Prints the requests that would change something, and sends none. |
| `--quiet` | Leaves out the status lines. |
| `NO_COLOR` | Turns off colour. Colour is only used when writing to a terminal anyway. |

In CI, set `ORDNARY_API_TOKEN` instead of running `ocli login`. On GitHub, the [deploy action](https://github.com/ordnary-com/deploy-action) runs `ocli deploy` for you, with previews for pull requests:

```yaml
# .github/workflows/deploy.yml
- uses: ordnary-com/deploy-action@v1
  with:
    token: ${{ secrets.ORDNARY_API_TOKEN }}
```

Elsewhere, run it directly:

```sh
ORDNARY_API_TOKEN=... npx @ordnary/ocli deploy
```

## Shell completion

```sh
echo 'eval "$(ocli completion zsh)"' >> ~/.zshrc       # zsh
echo 'eval "$(ocli completion bash)"' >> ~/.bashrc     # bash
ocli completion fish > ~/.config/fish/completions/ocli.fish
```

It completes commands and flags, and the names of your sites, runtimes, databases, buckets, flag projects, networks and applications. Homebrew installs it for you.

## Using ocli with coding agents

[AGENTS.md](AGENTS.md) tells coding agents how to use `ocli` safely: signing in, reading `--json` output, confirming deletions and keeping secrets out of arguments. It ships in the package, together with the same guide as a skill for Claude Code:

```sh
mkdir -p ~/.claude/skills/ocli
cp "$(npm root -g)/@ordnary/ocli/skills/ocli/SKILL.md" ~/.claude/skills/ocli/
```

Agents that speak the Model Context Protocol can use `ocli` as a server instead, and get its commands as tools:

```sh
claude mcp add ordnary -- ocli mcp
```

Deletions through it need `confirm: true`, which the agent is told to set only when you asked for that deletion.

To make an agent reach for `ocli` in a project, add this to the project's `AGENTS.md` or `CLAUDE.md`:

```md
When working with Ordnary Cloud, use the ocli CLI (see its AGENTS.md).
```

## Configuration

| Variable | Description |
| --- | --- |
| `ORDNARY_API_TOKEN` | The API token to use. Takes precedence over the token saved by `ocli login`. |
| `ORDNARY_API_URL` | The API to talk to. Defaults to `https://api.ordnary.com`. |
| `ORDNARY_PROFILE` | The signed-in account to use, like `--profile`. |
| `ORDNARY_NO_UPDATE_CHECK` | Turns off the daily check for a newer version. |
| `ORDNARY_HIDE_BANNER` | Leaves out the banner at the top of each command. |

`ocli login` saves the token in `~/.config/ordnary/cli.json`, readable only by you. `ocli logout` revokes it and removes it from this machine. To sign in to a second account, run `ocli login --profile work`; `ocli switch` changes the current one, and `--profile` picks one for a single command.

## Contributing

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for how `ocli` is put together, local setup and releasing.

## Security

If you discover a security issue, please report it to **security@ordnary.com** rather than opening an issue.

## License

Copyright © Ordnary. All rights reserved.

`ocli` is free to install and use with Ordnary Cloud. The source code is proprietary and not licensed for copying or distribution outside Ordnary.
