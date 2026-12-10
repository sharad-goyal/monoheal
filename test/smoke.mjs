// Smoke test: a pnpm workspace whose lockfile holds a version newer than minimumReleaseAge (the ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION
// case) and a project whose node_modules is gone. monoheal install must fix both with no manual step and leave the yaml unchanged.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const WIN = process.platform === "win32", bin = new URL("../bin/monoheal.mjs", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const d = mkdtempSync(join(tmpdir(), "monoheal-")), sh = (c, a, o = {}) => spawnSync(c, a, { cwd: d, encoding: "utf8", shell: WIN, ...o });
const ok = (c, m) => { if (!c) { console.error(`FAIL ${m}`); process.exit(1); } console.log(`PASS ${m}`); };
sh("git", ["init", "-q"]);
writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", private: true, dependencies: { "is-number": "^7.0.0" } }));
const yml = "packages: []\nminimumReleaseAge: 5256000\n"; writeFileSync(join(d, "pnpm-workspace.yaml"), yml); // 10 years: every version is "too new"
sh("git", ["add", "."]);
// a lockfile made without the policy, as on a machine that installed before the policy was set
ok(sh("pnpm", ["install", "--config.minimum-release-age=0", "--config.minimum-release-age-strict=false"]).status === 0, "seed lockfile");
writeFileSync(join(d, "pnpm-workspace.yaml"), yml);
const plain = sh("pnpm", ["install", "--no-frozen-lockfile"]); writeFileSync(join(d, "pnpm-workspace.yaml"), yml);
console.log(`plain pnpm install exit ${plain.status} (expected to fail on the policy)`);
rmSync(join(d, "node_modules"), { recursive: true, force: true });
const r = spawnSync(process.execPath, [bin, "install"], { cwd: d, encoding: "utf8" }); console.log(r.stdout.slice(-1500), r.stderr.slice(-800));
ok(r.status === 0, "monoheal install exit 0");
ok(existsSync(join(d, "node_modules", "is-number", "package.json")), "is-number installed");
ok(readFileSync(join(d, "pnpm-workspace.yaml"), "utf8") === yml, "pnpm-workspace.yaml unchanged");
ok(spawnSync(process.execPath, [bin, "doctor"], { cwd: d, encoding: "utf8" }).status === 0, "monoheal doctor exit 0");
writeFileSync(join(d, "monoheal.config.json"), JSON.stringify({ hooks: { "pre-doctor": "node -e \"require('fs').writeFileSync('hook.txt','ok')\"" } }));
spawnSync(process.execPath, [bin, "doctor"], { cwd: d, encoding: "utf8" });
ok(existsSync(join(d, "hook.txt")), "pre-doctor hook ran");
writeFileSync(join(d, "plug.mjs"), 'export default { name: "plug", commands: { hello: (ctx) => { ctx.say("hello from plugin"); return 0; } } };');
writeFileSync(join(d, "monoheal.config.json"), JSON.stringify({ plugins: ["./plug.mjs"] }));
const h = spawnSync(process.execPath, [bin, "hello"], { cwd: d, encoding: "utf8" });
ok(h.status === 0 && /hello from plugin/.test(h.stdout), "plugin command runs");
// a plugin shipped in a dependency, on a fresh clone (no node_modules): monoheal installs first, then loads it
mkdirSync(join(d, "plug-pkg"));
writeFileSync(join(d, "plug-pkg", "package.json"), JSON.stringify({ name: "plug-pkg", version: "1.0.0", type: "module", exports: { "./plugin": "./plugin.mjs" } }));
writeFileSync(join(d, "plug-pkg", "plugin.mjs"), 'export default { name: "pkg", commands: { hi: (ctx) => { ctx.say("hi from package plugin"); return 0; } } };');
const pk = JSON.parse(readFileSync(join(d, "package.json"), "utf8")); pk.dependencies["plug-pkg"] = "file:./plug-pkg"; writeFileSync(join(d, "package.json"), JSON.stringify(pk));
writeFileSync(join(d, "monoheal.config.json"), JSON.stringify({ plugins: ["plug-pkg/plugin"] }));
rmSync(join(d, "node_modules"), { recursive: true, force: true });
const hp = spawnSync(process.execPath, [bin, "hi"], { cwd: d, encoding: "utf8" }); console.log(hp.stdout.slice(-400), hp.stderr.slice(-400));
ok(hp.status === 0 && /hi from package plugin/.test(hp.stdout), "plugin from a dependency loads on a fresh clone (installs first)");
// workflow jobs: a plugin job, a config job (a "monoheal ..." line runs this monoheal), a built-in job, the job summary row, a failing job
writeFileSync(join(d, "wf.mjs"), 'export default { name: "wf", workflows: { "team-check": (ctx, a) => { ctx.say("team check " + a.join(" ")); return 0; } } };');
writeFileSync(join(d, "monoheal.config.json"), JSON.stringify({ plugins: ["./wf.mjs"], workflows: { greet: ["node -e \"console.log('greet ok')\"", "monoheal doctor"], bad: "node -e \"process.exit(3)\"" } }));
const sum = join(d, "summary.md"), wf = (...a) => spawnSync(process.execPath, [bin, "workflow", ...a], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: sum } });
const ls = wf("--list"); ok(ls.status === 0 && ["team-check", "greet", "install", "fresh-clone"].every((j) => ls.stdout.includes(j)), "workflow --list shows plugin, config and built-in jobs");
const tc = wf("team-check", "x"); ok(tc.status === 0 && /team check x/.test(tc.stdout) && /::group::monoheal workflow team-check/.test(tc.stdout), "plugin workflow job runs in a log group");
ok(wf("greet").status === 0 && /greet ok/.test(readFileSync(sum, "utf8") + wf("greet").stdout), "config workflow job runs its lines");
ok(wf("install").status === 0, "built-in workflow job install");
const bd = wf("bad"); ok(bd.status === 3 && /\| bad \| FAIL/.test(readFileSync(sum, "utf8")), "a failing job exits with its code and a FAIL summary row");
ok(wf("nope").status === 1, "unknown job fails");
// a workflow job on a fresh box: a plugin path inside node_modules is fetched alone with npm pack, no full install
rmSync(join(d, "node_modules"), { recursive: true, force: true });
writeFileSync(join(d, "monoheal.config.json"), JSON.stringify({ plugins: ["./sub/node_modules/is-number/index.js"], workflows: { hi: "node -e \"console.log('hi')\"" } }));
const pp = wf("hi"); console.log(pp.stdout.slice(-300), pp.stderr.slice(-300));
ok(pp.status === 0 && /fetched alone/.test(pp.stdout) && !existsSync(join(d, "node_modules")), "workflow job fetches a missing plugin with npm pack, no install");
rmSync(d, { recursive: true, force: true });
