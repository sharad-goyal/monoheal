// Broken pnpm (Windows PC Dec 13 2026: "...\.tools\pnpm\12.26.0\node_modules\pnpm\pnpm is not recognized", then "The system cannot
// find the path specified"): a pnpm that does not run is first on PATH, plus a broken self-switch copy in .tools.
// `monoheal install` must still work with only node + npm, and remove the broken copy.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const WIN = process.platform === "win32", bin = new URL("../bin/monoheal.mjs", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const ok = (c, m) => { if (!c) { console.error(`FAIL ${m}`); process.exit(1); } console.log(`PASS ${m}`); };
const d = mkdtempSync(join(tmpdir(), "monoheal-broken-")), bad = join(d, "badbin"), home = join(d, "home"); mkdirSync(bad); mkdirSync(home);
writeFileSync(join(bad, "pnpm.cmd"), "@echo The system cannot find the path specified. 1>&2\r\n@exit /b 1\r\n");
writeFileSync(join(bad, "pnpm"), "#!/bin/sh\necho 'pnpm: The system cannot find the path specified.' >&2; exit 1\n", { mode: 0o755 });
// a broken self-switch copy, where each OS keeps them
const tools = WIN ? join(home, "AppData", "Local", "pnpm", ".tools", "pnpm", "12.26.0") : join(home, ".local", "share", "pnpm", ".tools", "pnpm", "12.26.0");
mkdirSync(join(tools, "node_modules", "pnpm"), { recursive: true }); writeFileSync(join(tools, "node_modules", "pnpm", "pnpm"), "placeholder");
const app = join(d, "repo"); mkdirSync(app); spawnSync("git", ["init", "-q"], { cwd: app });
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "t", private: true, packageManager: "pnpm@10.25.0", dependencies: { "is-number": "^7.0.0" } }));
writeFileSync(join(app, "pnpm-workspace.yaml"), "packages: []\n");
const P = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const env = { ...process.env, [P]: bad + (WIN ? ";" : ":") + process.env[P], HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "AppData", "Local") }; delete env.PNPM_HOME;
ok(spawnSync("pnpm", ["-v"], { env, shell: WIN, encoding: "utf8" }).status !== 0, "pnpm on PATH is broken");
const r = spawnSync(process.execPath, [bin, "install"], { cwd: app, env, encoding: "utf8" }); console.log(r.stdout.slice(-1500), r.stderr.slice(-800));
ok(r.status === 0, "monoheal install exit 0 with a broken pnpm");
ok(existsSync(join(app, "node_modules", "is-number", "package.json")), "is-number installed");
ok(!existsSync(tools), "broken .tools copy removed");
