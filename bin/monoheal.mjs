#!/usr/bin/env node
// monoheal: one global command for Next.js pnpm monorepos. Every command installs what is missing first and fixes the
// usual pnpm failures by itself, so it works the same on a fresh clone and on a machine that is half set up.
// Zero dependencies. Works in PowerShell, cmd and sh.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

const WIN = process.platform === "win32";
const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const CONFIG_FILE = "monoheal.config.json";
const say = (m) => console.log(`monoheal: ${m}`);
const fail = (m, hint) => { console.error(`monoheal: ${m}${hint ? `\n  To fix: ${hint}` : ""}`); process.exit(1); };
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: "inherit", shell: WIN, ...opts });
const sh = (line, cwd) => spawnSync(line, { shell: true, stdio: "inherit", cwd });
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });

const USAGE = `monoheal ${VERSION}  (same in PowerShell, cmd and sh)

  monoheal git-clean [branch]  stash local changes, switch, pull, install everything
  monoheal go [branch]         git-clean, then start the app in dev mode
  monoheal dev   [app]         install if needed, build the workspace libraries the app imports, next dev
  monoheal build [app]         install if needed, next build
  monoheal start [app]         install if needed, build when sources changed, next start
  monoheal setup               repair pnpm, registry login, install everything, build the app (npm run setup)
  monoheal install             pnpm install in every pnpm root of the repo, fixing known pnpm failures
  monoheal update              remove node_modules, .next and lockfiles, then a clean install
  monoheal clean               alias of update
  monoheal test-app            install and build the configured test app
  monoheal deploy | release    run the "deploy" / "release" command from ${CONFIG_FILE}
  monoheal login               get a registry token ("registry" in ${CONFIG_FILE}) and/or run its "login" command
  monoheal doctor              check Node, pnpm, git, config, installs; prints PASS/FAIL per check
  monoheal workflow <job>      run one CI job the same way on a laptop and in CI (monoheal workflow --list)

  [app] is a folder (default: the "app" in ${CONFIG_FILE}, else the current folder if it is a Next.js app).
  Extra arguments after the app go to next (e.g. monoheal dev web -p 3001).
  Org settings (registry login, deploy targets) live in ${CONFIG_FILE}, never in this package.`;

// ---- repo, config ---------------------------------------------------------------------------------------------
const top = (() => { const r = git(process.cwd(), "rev-parse", "--show-toplevel"); return r.status === 0 ? resolve(r.stdout.trim()) : ""; })();
const root = top || process.cwd();
// the repo's own pnpm ("packageManager": "pnpm@X") when the global pnpm is another version: another major uses another
// store, and node_modules installed by one breaks the other (ERR_PNPM_UNEXPECTED_STORE)
const pmWant = (() => { try { return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager ?? "").match(/^pnpm@(\d[^+]*)/)?.[1] ?? ""; } catch { return ""; } })();
// pnpm repair, OS-aware (0.3.0): a global pnpm that is broken never blocks a command.
//  - Windows: pnpm's self-switch copies in %LOCALAPPDATA%\pnpm\.tools whose "pnpm" is a bare placeholder (no .exe, because npm 11
//    skipped pnpm's install script) are removed ("...\.tools\pnpm\<v>\node_modules\pnpm\pnpm is not recognized")
//  - Linux/macOS: copies in $PNPM_HOME/.tools (~/.local/share/pnpm, ~/Library/pnpm) whose pnpm does not run are removed
//  - when the pnpm on PATH does not run or is not the repo's ("packageManager": "pnpm@X"), that pnpm goes in ~/.monoheal/pnpm/<X>
//    with install scripts off and runs through node and its own bin/pnpm.mjs, so npm's allow-scripts or a stale shim cannot break it
const pnpmWorks = (cmd, args = []) => { const r = spawnSync(cmd, [...args, "-v"], { encoding: "utf8", shell: WIN && cmd === "pnpm", timeout: 30000 }); return r.status === 0 ? (r.stdout ?? "").trim() : ""; };
const cleanTools = () => { const homes = WIN ? [join(process.env.LOCALAPPDATA ?? "", "pnpm")] : [process.env.PNPM_HOME, join(homedir(), ".local", "share", "pnpm"), join(homedir(), "Library", "pnpm")].filter(Boolean);
  for (const h of [...new Set(homes)]) { const tools = join(h, ".tools", "pnpm"); if (!existsSync(tools)) continue;
    for (const v of readdirSync(tools)) { const t = join(tools, v); let bad = false;
      try { if (WIN) { const ph = join(t, "node_modules", "pnpm", "pnpm"); bad = existsSync(ph) && readFileSync(ph).subarray(0, 2).toString() !== "MZ" && !existsSync(join(t, "node_modules", "pnpm", "pnpm.exe")); }
        else { const b = join(t, "bin", "pnpm"); bad = !existsSync(b) || pnpmWorks(b) !== v; } } catch { bad = true; }
      if (bad) { try { rmSync(t, { recursive: true, force: true }); say(`removed a broken pnpm ${v} copy in ${t}`); } catch {} } } } };
const privatePnpm = (want) => { const d = join(homedir(), ".monoheal", "pnpm", want), js = join(d, "node_modules", "pnpm", "bin", "pnpm.mjs"), cjs = join(d, "node_modules", "pnpm", "bin", "pnpm.cjs");
  const entry = () => (existsSync(js) ? js : existsSync(cjs) ? cjs : "");
  const ok = () => !!entry() && pnpmWorks(process.execPath, [entry()]) === want;
  if (!ok()) { say(`putting pnpm ${want} in ${d} (no working global pnpm needed)`); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
    const r = spawnSync("npm", ["install", "--prefix", d, "--no-save", "--no-audit", "--no-fund", "--ignore-scripts", "--registry=https://registry.npmjs.org/", `pnpm@${want}`], { stdio: "inherit", shell: WIN, cwd: d, env });
    if (r.status !== 0 || !ok()) fail(`could not put pnpm ${want} in ${d}`, `delete ${d} and run the same command again`); }
  // child processes (next, package scripts) find this pnpm first
  const b = join(d, "shim"); mkdirSync(b, { recursive: true });
  writeFileSync(join(b, "pnpm.cmd"), `@"${process.execPath}" "${entry()}" %*\r\n`); writeFileSync(join(b, "pnpm"), `#!/bin/sh\nexec "${process.execPath}" "${entry()}" "$@"\n`, { mode: 0o755 });
  const P = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH"; process.env[P] = b + (WIN ? ";" : ":") + (process.env[P] ?? "");
  process.env.npm_config_manage_package_manager_versions = "false"; return [process.execPath, [entry()]]; };
const noPnpmCmd = ["-v", "--version", "-h", "--help", "help"].includes(process.argv[2] ?? "");
const PN = (() => { if (noPnpmCmd) return ["pnpm", []]; cleanTools(); const have = pnpmWorks("pnpm");
  if (have && (!pmWant || have === pmWant)) return ["pnpm", []];
  const want = pmWant || (spawnSync("npm", ["view", "pnpm", "version", "--registry=https://registry.npmjs.org/"], { encoding: "utf8", shell: WIN }).stdout ?? "").trim().split(/\s+/).pop();
  if (!want) fail("pnpm does not run here and its version could not be read from npm", "check the network, then the same command again");
  if (!have) say(`the pnpm on this machine does not run: using a private pnpm ${want}`); return privatePnpm(want); })();
const pnpm = (args, opts = {}) => spawnSync(PN[0], [...PN[1], ...args], { stdio: "inherit", shell: WIN && PN[0] === "pnpm", ...opts });
// config: monoheal.config.json, or the "monoheal" key of the root package.json
const config = (() => { const f = join(root, CONFIG_FILE); if (!existsSync(f)) { try { return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).monoheal ?? {}; } catch { return {}; } }
  try { return JSON.parse(readFileSync(f, "utf8")); } catch (e) { fail(`${CONFIG_FILE} is not valid JSON: ${e.message}`, `fix the JSON in ${f}`); } })();
const readPkg = (d) => { try { return JSON.parse(readFileSync(join(d, "package.json"), "utf8")); } catch { return null; } };
const isNextApp = (d) => { const p = readPkg(d); return !!p && !!({ ...p.dependencies, ...p.devDependencies }).next; };
// every folder with a package.json that git tracks (skips node_modules), plus the root
const packages = () => { const out = top ? git(top, "ls-files", "--", "package.json", "*/package.json").stdout.split("\n").filter(Boolean).map((f) => join(top, dirname(f))) : [root];
  return [...new Set(out)]; };
// pnpm roots: folders with pnpm-workspace.yaml, plus the root when it has a package.json
const pnpmRoots = () => { const ws = top ? git(top, "ls-files", "--", "pnpm-workspace.yaml", "*/pnpm-workspace.yaml").stdout.split("\n").filter(Boolean).map((f) => join(top, dirname(f))) : [];
  const rs = [...new Set([...(existsSync(join(root, "package.json")) ? [root] : []), ...ws])];
  // a Next app outside any pnpm workspace is its own root
  for (const d of packages()) if (isNextApp(d) && !rs.some((r) => d === r || d.startsWith(r + sep))) rs.push(d);
  return rs; };
const rootOf = (d) => pnpmRoots().filter((r) => d === r || d.startsWith(r + sep)).sort((a, b) => b.length - a.length)[0] ?? d;

// ---- self-healing install ---------------------------------------------------------------------------------------
// Known pnpm failures and their fix, then one more try:
//  - a lockfile entry newer than minimumReleaseAge (ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION): pnpm 12 is strict whenever the
//    setting is explicit and a non-interactive shell cannot approve; drop the local lockfile, resolve again non-strict
//  - a stale or mismatched lockfile: drop it
//  - node_modules made by another store or pnpm version: drop node_modules
// pnpm-workspace.yaml is put back as it was, so the working tree stays clean.
const FIXES = [
  { re: /MINIMUM_RELEASE_AGE|minimumReleaseAge|lockfile entries failed|ERR_PNPM_LOCKFILE|ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_BROKEN_LOCKFILE/, why: "the local lockfile is stale or newer than the release-age policy: resolving fresh",
    fix: (r) => rmSync(join(r, "pnpm-lock.yaml"), { force: true }), args: ["--config.minimum-release-age-strict=false"] },
  { re: /ERR_PNPM_UNEXPECTED_(VIRTUAL_)?STORE|has to be recreated|ERR_PNPM_MODULES_/, why: "node_modules was made by another pnpm or store: recreating it",
    fix: (r) => rmSync(join(r, "node_modules"), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }), args: [] },
  { re: /EPERM|EBUSY|EACCES.*node_modules/, why: "a file was locked (Windows antivirus or an open editor): waiting 5 s",
    fix: () => spawnSync(process.execPath, ["-e", "setTimeout(()=>{},5000)"]), args: [] },
];
const install = (r) => {
  const yml = join(r, "pnpm-workspace.yaml"), y0 = existsSync(yml) ? readFileSync(yml, "utf8") : null;
  let extra = [];
  for (let i = 0; i < 3; i++) {
    say(`pnpm install in ${relative(root, r) || "."}`);
    const p = pnpm(["install", "--no-frozen-lockfile", "--config.confirm-modules-purge=false", ...extra], { cwd: r, encoding: "utf8", shell: WIN, stdio: ["inherit", "pipe", "pipe"] });
    const out0 = `${p.stdout ?? ""}${p.stderr ?? ""}`; // a failure monoheal fixes prints one line, not pnpm's error box
    if (p.status === 0 || i === 2 || !FIXES.some((x) => x.re.test(out0))) { process.stdout.write(p.stdout ?? ""); process.stderr.write(p.stderr ?? ""); }
    if (y0 !== null && existsSync(yml) && readFileSync(yml, "utf8") !== y0) writeFileSync(yml, y0);
    if (p.error) fail(`could not run pnpm (${p.error.message})`, "npm i -g pnpm   (or: corepack enable)");
    if (p.status === 0) return true;
    const out = `${p.stdout ?? ""}${p.stderr ?? ""}`, f = FIXES.find((x) => x.re.test(out));
    if (!f || i === 2) return false;
    say(f.why); f.fix(r); extra = [...new Set([...extra, ...f.args])];
  }
  return false;
};
// "registry": { "url", "tokenCommand" (prints a token), "sessionCommand" (signs in when tokenCommand fails) }: the token goes
// to ~/.npmrc for that registry only. "login": any other command. Both run before every install.
const login = () => { const g = config.registry; if (!config.login && !g?.tokenCommand) return;
  if (config.loginCheck && sh(config.loginCheck, root).status === 0) return say("registry login still valid");
  if (config.login) { say(`login: ${config.login}`); if (sh(config.login, root).status !== 0) fail("the login command failed", `run it yourself to see why: ${config.login}`); }
  if (!g?.tokenCommand || !g.url) return; const get = () => spawnSync(g.tokenCommand, { shell: true, cwd: root, encoding: "utf8" });
  let r = get(); if (r.status !== 0 && g.sessionCommand && !process.env.CI) { say(`no session: ${g.sessionCommand}`); sh(g.sessionCommand, root); r = get(); }
  const tok = (r.stdout || "").trim(); if (r.status !== 0 || !tok) fail("could not get a registry token", `run it yourself to see why: ${g.tokenCommand}`);
  const rc = join(homedir(), ".npmrc"), key = `${g.url.replace(/^https?:/, "").replace(/\/?$/, "/")}:_authToken=`;
  const ls = (existsSync(rc) ? readFileSync(rc, "utf8").split(/\r?\n/) : []).filter((l) => l.trim() && !l.startsWith(key));
  writeFileSync(rc, [...ls, key + tok].join("\n") + "\n"); say(`registry token saved for ${g.url}`); };
const installAll = (only) => { const rs = only ? [...new Set(only.map(rootOf))] : pnpmRoots(); login();
  for (const r of rs) if (!install(r)) fail(`pnpm install failed in ${relative(root, r) || "."} (the error is above)`, "monoheal update"); };
// an install is missing or half done: no node_modules, or a declared dependency is not linked
const needsInstall = (d) => { const p = readPkg(d); if (!p) return false;
  return Object.keys({ ...p.dependencies, ...p.devDependencies }).some((n) => !existsSync(join(d, "node_modules", n, "package.json"))); };

// ---- apps -----------------------------------------------------------------------------------------------------
const pickApp = (arg) => {
  const cands = [arg && resolve(process.cwd(), arg), arg && resolve(root, arg), config.app && resolve(root, config.app), process.cwd()].filter(Boolean);
  const d = cands.find((c) => existsSync(join(c, "package.json")) && isNextApp(c));
  if (!d) fail(`no Next.js app found${arg ? ` at "${arg}"` : ""}`, `monoheal dev <app folder>, or set "app" in ${CONFIG_FILE}`);
  return d; };
// workspace libraries the app links whose build output is missing: build them in dependency order
const buildLinkedLibs = (app) => { const seen = new Set(), order = [];
  const visit = (d) => { const p = readPkg(d) ?? {}; for (const n of Object.keys({ ...p.dependencies })) { const l = join(d, "node_modules", n);
    if (!existsSync(l)) continue; let r; try { r = (WIN ? l : spawnSync("realpath", [l], { encoding: "utf8" }).stdout.trim()) || l; } catch { r = l; }
    if (r.includes(`${sep}node_modules${sep}`) || seen.has(r) || r === app || !r.startsWith(root)) continue; seen.add(r); visit(r); order.push(r); } };
  visit(app);
  for (const d of order) { const p = readPkg(d) ?? {}, x = p.exports?.["."] ?? p.exports, entry = p.main ?? (typeof x === "string" ? x : x?.import ?? x?.default);
    if (!p.scripts?.build || !entry || existsSync(join(d, entry))) continue;
    say(`building ${relative(root, d)} (the app imports it; ${entry} is missing)`); if (pnpm(["run", "build"], { cwd: d }).status !== 0) fail(`build failed in ${relative(root, d)}`); } };
const next = (app, cmd, rest) => { const r = pnpm(["exec", "next", cmd, ...rest], { cwd: app }); return r.status ?? 1; };
const ensure = (app) => { if (process.env.MONOHEAL_INSTALLED || !needsInstall(app)) return; installAll([app]); };
const newestSource = (app) => { const fs = top ? git(app, "ls-files", "--", ".").stdout.split("\n").filter(Boolean) : [];
  return Math.max(0, ...fs.map((f) => { try { return statSync(join(app, f)).mtimeMs; } catch { return 0; } })); };

// ---- git-clean ----------------------------------------------------------------------------------------------------
const gitClean = (branchArg) => {
  if (!top) fail("not inside a git repository", "cd into the repository first");
  if (WIN) git(top, "config", "core.longpaths", "true");
  const cur = git(top, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const branch = branchArg || (cur !== "HEAD" ? cur : process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || "main");
  if (git(top, "status", "--porcelain", "--untracked-files=all").stdout.trim()) {
    const name = `monoheal ${new Date().toISOString()}`;
    if (git(top, "-c", "user.name=monoheal", "-c", "user.email=monoheal@localhost", "stash", "push", "--include-untracked", "-m", name).status !== 0) fail("git stash failed; nothing was removed");
    say(`local changes saved in a stash "${name}" (git stash list; git stash pop)`);
  } else say("working tree already clean");
  if (run("git", ["fetch", "origin", "--prune"], { cwd: top }).status !== 0) fail("git fetch failed", "check your network and git credentials");
  if (run("git", ["checkout", branch], { cwd: top }).status !== 0) fail(`git checkout ${branch} failed`);
  if (run("git", ["pull", "--ff-only", "origin", branch], { cwd: top }).status !== 0) {
    const keep = `monoheal-backup/${branch}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    if (git(top, "branch", keep).status !== 0 || git(top, "reset", "--hard", `origin/${branch}`).status !== 0) fail(`could not move ${branch} to origin/${branch}`);
    say(`${branch} had local commits that are not on origin: kept on branch ${keep}, now at origin/${branch}`);
  }
  installAll();
  say(`on ${branch} at ${git(top, "rev-parse", "--short", "HEAD").stdout.trim()}, installed`);
};

// ---- update (clean install) ------------------------------------------------------------------------------------------
const update = () => {
  for (const d of packages()) for (const n of [".next", "node_modules", "pnpm-lock.yaml", "package-lock.json", "yarn.lock"]) {
    const f = join(d, n); if (existsSync(f)) { say(`remove ${relative(root, f)}`); rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } }
  installAll();
};

// ---- doctor ----------------------------------------------------------------------------------------------------------
const doctor = () => { let bad = 0; const row = (ok, name, note) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? `  (${note})` : ""}`); if (!ok) bad++; };
  const v = (c, a) => { const r = spawnSync(c, a, { encoding: "utf8", shell: WIN }); return r.status === 0 ? r.stdout.trim() : ""; };
  row(Number(process.versions.node.split(".")[0]) >= 20, "node", process.version);
  const pn = v("pnpm", ["-v"]); row(!!pn, "pnpm", pn || "not found: npm i -g pnpm");
  row(!!v("git", ["--version"]), "git");
  row(!!top, "git repository", top || "not inside one");
  row(true, CONFIG_FILE, existsSync(join(root, CONFIG_FILE)) ? "found" : "none (optional)");
  for (const d of packages()) if (readPkg(d)) row(!needsInstall(d), `installed: ${relative(root, d) || "."}`, needsInstall(d) ? "run monoheal git-clean" : "");
  process.exit(bad ? 1 : 0); };

// pre-<command> / post-<command> hooks from the config, e.g. "hooks": {"pre-deploy": "<team guard>"}
const hook = (when, c) => { for (const p of plugins) { const f = p.hooks?.[`${when}-${c}`]; if (typeof f === "function") { try { f(ctx); } catch (e) { fail(`${p.name ?? p.spec} ${when}-${c}: ${e.message}`); } } }
  const line = config.hooks?.[`${when}-${c}`]; if (!line) return; say(`${when}-${c}: ${line}`);
  if (sh(line, root).status !== 0) fail(`the ${when}-${c} hook failed (the error is above)`, `fix it or remove "${when}-${c}" from ${CONFIG_FILE}`); };

// ---- plugins -------------------------------------------------------------------------------------------------------
// "plugins": ["some-package", "./tools/my-plugin.mjs"] in the config. A plugin is an ES module whose default export is
// { name, commands: { <cmd>: (ctx, args) => exitCode }, hooks: { "pre-build": (ctx) => void } }.
// Packages resolve from the repo root's node_modules, so a private plugin can ship inside any dependency (team checks,
// deploy rules). A plugin command with the same name as a built-in one replaces it.
const plugins = [];
const ctx = { root, top, config, say, fail, install: (dirs) => installAll(dirs), packages, pnpmRoots, sh, run };
const resolvePlugin = (spec) => { try { return spec.startsWith(".") || spec.startsWith("/") || /^[A-Z]:/i.test(spec) ? (existsSync(resolve(root, spec)) ? pathToFileURL(resolve(root, spec)).href : "") : pathToFileURL(createRequire(join(root, "package.json")).resolve(spec)).href; } catch { return ""; } };
// a fresh clone has no node_modules yet: install once (login first), then load the plugins
// --version, help, login and install never need a plugin (a fresh clone has none installed yet)
const noPlugins = ["-v", "--version", "-h", "--help", "help", "login", "install", "i"].includes(process.argv[2] ?? "--help");
// `workflow` jobs on a fresh CI box: a plugin given as a path inside node_modules ("./app/node_modules/<pkg>/plugin.mjs") is
// fetched alone with npm pack (version from the pnpm catalog, else latest), so a job does not pay for a full install.
// Only for plugins that need nothing but Node itself; other commands still install first.
const packPlugin = (spec) => { const m = spec.replace(/\\/g, "/").match(/node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/); if (!m) return "";
  const ws = join(root, "pnpm-workspace.yaml"), esc = m[1].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const ver = (existsSync(ws) ? readFileSync(ws, "utf8").match(new RegExp(`^\\s+['"]?${esc}['"]?:\\s*['"]?([^\\s'"#]+)`, "m"))?.[1] : "") || "latest";
  const dir = join(homedir(), ".monoheal", "plugins", `${m[1].replace("/", "+")}@${ver}`); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); login();
  const p = spawnSync("npm", ["pack", `${m[1]}@${ver}`, "--silent", "--pack-destination", dir], { cwd: root, encoding: "utf8", shell: WIN }); // the repo .npmrc picks the registry
  const tgz = (p.stdout ?? "").trim().split(/\r?\n/).pop(); if (p.status !== 0 || !tgz) { say(`npm pack ${m[1]}@${ver} failed: ${(p.stderr ?? "").trim().split("\n").pop()}`); return ""; }
  if (spawnSync("tar", ["-xzf", tgz], { cwd: dir }).status !== 0) return "";
  const file = join(dir, "package", m[2]); if (!existsSync(file)) return ""; say(`plugin ${m[1]}@${ver} fetched alone (npm pack) for this workflow job`); return pathToFileURL(file).href; };
const packed = {};
if (!noPlugins && process.argv[2] === "workflow") for (const spec of config.plugins ?? []) if (!resolvePlugin(spec)) packed[spec] = packPlugin(spec);
if (!noPlugins && (config.plugins ?? []).some((spec) => !resolvePlugin(spec) && !packed[spec])) { say("a plugin from the config is not installed yet: installing first"); installAll(); }
for (const spec of noPlugins ? [] : config.plugins ?? []) { const url = resolvePlugin(spec) || packed[spec];
  if (!url) fail(`plugin "${spec}" is not installed`, `add it to the root package.json dependencies, then monoheal install`);
  const m = await import(url); plugins.push({ spec, ...(m.default ?? m) }); }
const pluginCmd = (c) => plugins.find((p) => typeof p.commands?.[c] === "function");

// ---- workflow (thin CI files: npm i -g monoheal, then monoheal workflow <job>) -----------------------------------------
// A job comes from a plugin ("workflows": { <job>: (ctx, args) => exitCode }), else "workflows" in the config (a command
// line or a list of them; "monoheal ..." lines run this same monoheal), else a built-in job. In GitHub Actions each job
// gets a log group and one row in the job summary.
const BUILTIN_JOBS = { install: "monoheal install", "clean-update": "monoheal update", doctor: "monoheal doctor",
  build: "monoheal test-app", "type-check": "monoheal type-check", "fresh-clone": "monoheal fresh-clone" };
const typeCheck = () => { installAll(); let bad = 0;
  for (const d of packages()) if (existsSync(join(d, "tsconfig.json")) && readPkg(d)) { say(`tsc --noEmit in ${relative(root, d) || "."}`); if (pnpm(["exec", "tsc", "--noEmit", "-p", "."], { cwd: d }).status !== 0) bad++; }
  process.exit(bad ? 1 : 0); };
// a fresh clone of this commit in a temp folder: install and build there, so nothing left on the machine can hide a failure
const freshClone = () => { if (!top) fail("not inside a git repository");
  const d = join(process.env.RUNNER_TEMP || homedir(), `monoheal-fresh-${Date.now()}`), sha = git(top, "rev-parse", "HEAD").stdout.trim();
  if (run("git", ["clone", "-q", "--no-checkout", top, d]).status !== 0 || run("git", ["checkout", "-q", sha], { cwd: d }).status !== 0) fail("could not clone this commit");
  say(`fresh clone of ${sha.slice(0, 7)} in ${d}`); const r = spawnSync(process.execPath, [process.argv[1], "test-app"], { cwd: d, stdio: "inherit" });
  rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); process.exit(r.status ?? 1); };
const workflow = async (job, args) => {
  const pj = plugins.find((p) => typeof p.workflows?.[job] === "function"), cj = config.workflows?.[job] ?? BUILTIN_JOBS[job];
  const list = () => [...new Set([...plugins.flatMap((p) => Object.keys(p.workflows ?? {})), ...Object.keys(config.workflows ?? {}), ...Object.keys(BUILTIN_JOBS)])];
  if (!job || job === "--list") { console.log(list().join("\n")); return 0; }
  if (!pj && !cj) fail(`unknown workflow job "${job}"`, `one of: ${list().join(", ")}`);
  const GH = !!process.env.GITHUB_ACTIONS, t0 = Date.now(); if (GH) console.log(`::group::monoheal workflow ${job}`);
  let code = 0;
  if (pj) code = (await pj.workflows[job](ctx, args)) ?? 0;
  else for (const line of [].concat(cj)) { const self = line.match(/^monoheal\s+(.*)$/);
    const r = self ? spawnSync(process.execPath, [process.argv[1], ...self[1].split(/\s+/), ...args], { cwd: root, stdio: "inherit" }) : sh(line, root);
    code = r.status ?? 1; if (code) break; }
  if (GH) { console.log("::endgroup::"); if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `| ${job} | ${code ? "FAIL" : "PASS"} | ${Math.round((Date.now() - t0) / 1000)} s |\n`, { flag: "a" }); }
  if (code) console.error(`monoheal: workflow job "${job}" failed (exit ${code}; the error is above)`);
  return code; };

// ---- main ------------------------------------------------------------------------------------------------------------
const [cmd = "--help", ...rest] = process.argv.slice(2);
if (!cmd.startsWith("-") && cmd !== "help") { hook("pre", cmd); process.on("exit", (code) => { if (code === 0) hook("post", cmd); }); }
const appAndArgs = () => { const a = rest[0] && !rest[0].startsWith("-") ? rest[0] : ""; return [pickApp(a), a ? rest.slice(1) : rest]; };
if (pluginCmd(cmd)) { const code = await pluginCmd(cmd).commands[cmd](ctx, rest); process.exit(typeof code === "number" ? code : 0); }
switch (cmd) {
  case "-v": case "--version": console.log(VERSION); break;
  case "-h": case "--help": case "help": console.log(USAGE); break;
  case "login": login(); break;
  case "install": case "i": installAll(); break;
  case "git-clean": gitClean(rest[0]); break;
  case "update": case "clean": case "clean-update": update(); break;
  case "doctor": doctor(); break;
  case "workflow": process.exit(await workflow(rest[0], rest.slice(1)));
  case "type-check": typeCheck(); break;
  case "fresh-clone": freshClone(); break;
  case "dev": { const [app, a] = appAndArgs(); ensure(app); buildLinkedLibs(app); process.exit(next(app, "dev", a)); }
  case "build": { const [app, a] = appAndArgs(); ensure(app); buildLinkedLibs(app); process.exit(next(app, "build", a)); }
  case "start": { const [app, a] = appAndArgs(); ensure(app); buildLinkedLibs(app);
    const id = join(app, ".next", "BUILD_ID"); const why = !existsSync(id) ? "no production build yet" : statSync(id).mtimeMs < newestSource(app) ? "sources changed since the last build" : "";
    if (why) { say(`${why}: next build first`); if (next(app, "build", []) !== 0) fail("next build failed, so there is nothing to start (the error is above)"); }
    process.exit(next(app, "start", a)); }
  case "go": { gitClean(rest[0] && !rest[0].startsWith("-") ? rest[0] : ""); const app = pickApp(config.testApp ?? config.app ?? ""); process.env.MONOHEAL_INSTALLED = "1"; buildLinkedLibs(app); process.exit(next(app, "dev", [])); }
  // setup (0.3.0): one command out of the box on Windows, macOS and Linux, launched by npm (npm run setup): pnpm repair (above),
  // registry login from the config, install every pnpm root, build the workspace libraries and the configured app
  case "setup": { login(); installAll(); const app = pickApp(config.testApp ?? config.app ?? ""); process.env.MONOHEAL_INSTALLED = "1"; buildLinkedLibs(app); const c = next(app, "build", []); if (c === 0) say("setup done. Run the app with: npm start"); process.exit(c); }
  case "test-app": { const app = pickApp(config.testApp ?? config.app ?? ""); ensure(app); buildLinkedLibs(app); process.exit(next(app, "build", [])); }
  case "deploy": case "release": { const c = config[cmd]; if (!c) fail(`no "${cmd}" command in ${CONFIG_FILE}`, `add "${cmd}": "<your command>" to ${CONFIG_FILE}`);
    login(); process.exit(sh([c, ...rest].join(" "), root).status ?? 1); }
  default: { const extra = plugins.flatMap((p) => Object.keys(p.commands ?? {})); console.error(`monoheal: unknown command "${cmd}"\n\n${USAGE}`); process.exit(1); }
}
