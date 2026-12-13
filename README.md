# monoheal

One command for Next.js pnpm monorepos that works out of the box: on a fresh clone, on a half-installed machine, on Windows, macOS and Linux.

Each command installs what is missing first, then fixes the usual pnpm failures by itself and tries again. No more "delete node_modules and the lockfile, then try again" by hand.

```sh
npm i -g monoheal
```

Requires Node 20 or newer, pnpm and git. It has no dependencies.


## A broken pnpm is fixed, not reported (0.3.0)

`monoheal` needs only Node and npm. When the `pnpm` on PATH does not run (a half-installed self-update, npm's allow-scripts
skipping pnpm's install script, a stale shim), or is not the repo's `packageManager` version, monoheal removes the broken copy
(`%LOCALAPPDATA%\pnpm\.tools` on Windows, `$PNPM_HOME/.tools` on Linux and macOS) and runs the right pnpm from
`~/.monoheal/pnpm/<version>`. Repos can expose it as two npm scripts:

```json
"scripts": { "setup": "npx -y monoheal@latest setup", "start": "npx -y monoheal@latest start" }
```

`npm run setup` repairs pnpm, logs in to the registry from monoheal.config.json, installs everything and builds the app.
`npm start` runs it. Registry, account and login commands live only in the repo's config, never in this package.

## Commands

Run them from anywhere inside the repo. They work the same in PowerShell, cmd and sh.

| Command | What it does |
|---|---|
| `monoheal git-clean [branch]` | Stashes local changes (nothing is lost: `git stash list`), switches branch, pulls, then installs every pnpm root |
| `monoheal go [branch]` | `git-clean`, then starts the app in dev mode |
| `monoheal dev [app] [-- next args]` | Installs if needed, builds the workspace libraries the app imports, then runs `next dev` |
| `monoheal build [app]` | Installs if needed, then runs `next build` |
| `monoheal start [app]` | Installs if needed, builds when sources changed since the last build, then runs `next start` |
| `monoheal install` | `pnpm install` in every pnpm root, with the fixes below |
| `monoheal update` (or `clean`) | Removes `node_modules`, `.next` and lockfiles everywhere, then a clean install |
| `monoheal doctor` | Checks Node, pnpm, git, the config and each package's install. Prints PASS or FAIL per line |
| `monoheal test-app` | Installs and builds the configured test app |
| `monoheal deploy` / `monoheal release` | Runs your own `deploy` / `release` command from the config |
| `monoheal login` | Gets a private registry token from your own command and saves it to `~/.npmrc`, or runs your own login command |

`[app]` is a folder. When you leave it out, monoheal uses `app` from the config, or the current folder if it is a Next.js app.

### Use it from package.json

Keep your scripts and point them at monoheal:

```json
{
  "scripts": {
    "dev": "monoheal dev",
    "build": "monoheal build",
    "start": "monoheal start",
    "git-clean": "monoheal git-clean",
    "update": "monoheal update"
  }
}
```

## What it fixes by itself

| pnpm failure | Fix, then one more try |
|---|---|
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` (a lockfile entry newer than `minimumReleaseAge`) | Drops the local lockfile and resolves again non-strict. pnpm 12 is strict whenever the setting is explicit, and a non-interactive shell cannot approve the prompt |
| Stale, broken or mismatched lockfile | Drops the local lockfile |
| `node_modules` made by another pnpm version or store | Recreates `node_modules` |
| `EPERM` / `EBUSY` (Windows antivirus or an editor holding a file) | Waits 5 seconds |
| `Cannot find module .../next/dist/bin/next` after a failed install | `dev`, `build` and `start` install first when a dependency is missing |
| A workspace library the app imports has no build output yet | Builds it first, in dependency order |

`pnpm-workspace.yaml` is always put back the way it was, so your working tree stays clean.

## Config (optional)

Settings that belong to your team, not to this package, go in `monoheal.config.json` at the repo root:

```json
{
  "app": "apps/web",
  "testApp": "apps/web",
  "registry": { "url": "https://npm.example.com/repo/", "tokenCommand": "a command that prints a token", "sessionCommand": "a command that signs you in" },
  "login": "your-registry-login-command",
  "loginCheck": "a command that exits 0 while the login is still valid",
  "deploy": "your-deploy-command",
  "release": "your-release-command"
}
```

Every field is optional. monoheal never ships registry URLs, account IDs or deploy targets.

## Hooks

Any command can have a `pre-<command>` and a `post-<command>` hook in the config. A failing `pre-` hook stops the command.

```json
{ "hooks": { "pre-deploy": "node scripts/check.mjs", "post-build": "node scripts/report-size.mjs" } }
```

## Plugins

A plugin adds commands and hooks, or replaces a built-in command. Use one for your team's own checks and deploy rules. List plugins in the config. A package name resolves from the repo's `node_modules`, so a private plugin can ship inside any dependency you already install:

```json
{ "plugins": ["@acme/monoheal-plugin", "./tools/local-plugin.mjs"] }
```

```js
// a plugin is an ES module
export default {
  name: "acme",
  commands: {
    deploy: (ctx, args) => ctx.sh("acme-deploy " + args.join(" "), ctx.root).status,
    check: (ctx) => (ctx.sh("node scripts/team-check.mjs", ctx.root).status === 0 ? 0 : 1),
  },
  hooks: { "pre-build": (ctx) => ctx.say("checking...") },
};
```

`ctx` holds `root`, `config`, `say`, `fail`, `sh`, `run`, `install(dirs)`, `packages()` and `pnpmRoots()`. The config can also live under a `"monoheal"` key in the root `package.json`.

## CI workflows

Keep workflow files thin: install monoheal, then run one job. The same job runs on a laptop.

```yaml
steps:
  - uses: actions/checkout@v5
  - uses: actions/setup-node@v5
    with: { node-version: 24 }
  - run: npm i -g monoheal
  - run: monoheal workflow type-check
```

Built-in jobs: `install`, `clean-update`, `doctor`, `build` (the test app), `type-check` (`tsc --noEmit` in every package
with a tsconfig.json) and `fresh-clone` (clones the current commit into a temp folder and builds it there, so nothing left
on the machine can hide a failure). `monoheal workflow --list` prints every job.

Add your own in the config, as one command or a list (a `monoheal ...` line runs the same monoheal):

```json
{ "workflows": { "lint": ["monoheal install", "pnpm -r lint"] } }
```

A plugin can add jobs too: `export default { name: "team", workflows: { "team-check": (ctx, args) => 0 } }`.
In GitHub Actions each job prints in a log group and adds a PASS/FAIL row to the job summary.

On a fresh CI box a `workflow` job does not install the whole repo just to load a plugin: a plugin given as a path inside
`node_modules` (`"./app/node_modules/<package>/plugin.mjs"`) is fetched alone with `npm pack` (version from the pnpm catalog,
else latest). This is for plugins that need only Node itself.

## Test

```sh
npm test
```

The smoke test builds a pnpm workspace whose lockfile breaks the release-age policy and whose `node_modules` is gone. It checks that `monoheal install` fixes both and leaves `pnpm-workspace.yaml` unchanged.

## License

MIT
