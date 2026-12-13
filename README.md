<img src="https://raw.githubusercontent.com/ordnary-com/.github/main/profile/ordnary-mark.png" alt="Ordnary Cloud" width="72">

<a href="https://www.npmjs.com/package/@ordnary/ocli"><img src="https://img.shields.io/npm/v/@ordnary/ocli?logo=npm&logoColor=white&color=CB3837" alt="npm version"></a>
<a href="https://discord.ordnary.com"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
<a href="https://github.com/ordnary-com/ocli"><img src="https://img.shields.io/badge/GitHub-ordnary--com%2Focli-181717?logo=github&logoColor=white" alt="GitHub"></a>

`ocli` is the command line for Ordnary Cloud. With it you deploy sites and runtimes, query databases, upload files, turn feature flags on and off, and manage private networks and protected websites, all from your terminal or a CI pipeline.

`ocli` signs in through your browser, like `wrangler login`, and works with an API token on your Ordnary Cloud account. Everything it does goes through the same API as the [console](https://console.cloud.ordnary.com), so it is subject to the same permissions, limits and billing.

## Install

```sh
npm install --global @ordnary/ocli
```

`ocli` needs Node.js 20 or later and has no other dependencies. You can also run it without installing:

```sh
npx @ordnary/ocli sites list
```

## Quick start

```sh
ocli login                                  # approve in the browser
ocli sites create blog
ocli sites deploy ./dist --site blog        # live at https://blog.site.ordnary.com
```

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
| `ocli runtimes` | Serverless JavaScript on `<name>.runtime.ordnary.com`: deploy scripts, variables and secrets, and see metrics. |
| `ocli serverlite` | Serverless SQLite databases: run SQL from an argument, a file or standard input, and list tables. |
| `ocli storage` | Ordnary Object Storage: create buckets, list, upload and delete files. Large files are uploaded in parts. |
| `ocli halyard` | Feature flags: create projects and flags, and turn flags on or off per environment. |
| `ocli interconnect` | Private networks between your machines, their machines and enrollment keys. |
| `ocli netway` | Put your own websites and APIs behind Netway, with the DNS records to add. |
| `ocli login`, `logout`, `whoami` | Sign in through the browser, sign out, and show the token in use. |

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

# Upload a file into a folder of a bucket
ocli storage put logo.png assets/img/

# Turn a feature flag on in staging
ocli halyard on web new-checkout --env staging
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

In CI, set `ORDNARY_API_TOKEN` instead of running `ocli login`:

```yaml
# .github/workflows/deploy.yml
- run: npx @ordnary/ocli sites deploy ./dist --site blog
  env:
    ORDNARY_API_TOKEN: ${{ secrets.ORDNARY_API_TOKEN }}
```

## Using ocli with coding agents

[AGENTS.md](AGENTS.md) tells coding agents how to use `ocli` safely: signing in, reading `--json` output, confirming deletions and keeping secrets out of arguments. It ships in the package, together with the same guide as a skill for Claude Code:

```sh
mkdir -p ~/.claude/skills/ocli
cp "$(npm root -g)/@ordnary/ocli/skills/ocli/SKILL.md" ~/.claude/skills/ocli/
```

To make an agent reach for `ocli` in a project, add this to the project's `AGENTS.md` or `CLAUDE.md`:

```md
When working with Ordnary Cloud, use the ocli CLI (see its AGENTS.md).
```

## Configuration

| Variable | Description |
| --- | --- |
| `ORDNARY_API_TOKEN` | The API token to use. Takes precedence over the token saved by `ocli login`. |
| `ORDNARY_API_URL` | The API to talk to. Defaults to `https://api.ordnary.com`. |
| `ORDNARY_HIDE_BANNER` | Leaves out the banner at the top of each command. |

`ocli login` saves the token in `~/.config/ordnary/cli.json`, readable only by you. `ocli logout` revokes it and removes it from this machine.

## Contributing

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for how `ocli` is put together, local setup and releasing.

## Security

If you discover a security issue, please report it to **security@ordnary.com** rather than opening an issue.

## License

Copyright © Ordnary. All rights reserved.

`ocli` is free to install and use with Ordnary Cloud. The source code is proprietary and not licensed for copying or distribution outside Ordnary.
