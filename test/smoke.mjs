// Smoke test: a pnpm workspace whose lockfile holds a version newer than minimumReleaseAge (the ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION
// case) and a project whose node_modules is gone. monoheal install must fix both with no manual step and leave the yaml unchanged.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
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
rmSync(d, { recursive: true, force: true });
